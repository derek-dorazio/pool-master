/**
 * The rate-limit finding (league model 1c, #2038): a Provider that has turned every call away for
 * a while raises one PROVIDER_RATE_LIMITED finding on each league it syncs. It is a WARNING once
 * the streak has lasted a quarter of an hour, and an ERROR once it has lasted the league's quiet
 * threshold (`ProviderLeague.quietAfterMinutes`), when its games would already have gone quiet.
 * The Provider's next answer ends the streak and resolves its findings.
 *
 * The provider call policy tells the watch of every call's ending, synchronously; the watch does
 * its database work after, one Provider at a time, so a call never waits on it. Each raise and
 * each resolve commits in a unit of work of its own (#3683). The streak is
 * held in memory by each task: a task that restarts begins a new one, and resolves what an
 * earlier task left open at the first answer it hears. The Provider's leagues are read when the
 * watch acts, never held (#3383): a refusing Provider's leagues are read at most once per
 * `recheckMs`, from that far into the streak, so a severity changes that soon after its threshold.
 */
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { ProviderSyncFindingSeverity, providerRowOf, type ProviderCode, type ProviderRowRef } from '@poolmaster/shared/domain';
import type { EventSyncedLeague, ProviderSettingsRepository, UnitOfWork } from '@poolmaster/shared/db';
import { errorMessage } from '../../../core/error-message';
import type { ProviderRateLimitObserver } from '../core/provider-call-policy';
import type { ProviderSyncFindingService } from './provider-sync-finding-service';

/** How long a Provider rate limits every call before its leagues get a WARNING: when a root admin is told, so a product rule and not system tuning. */
export const PROVIDER_RATE_LIMITED_WARNING_AFTER_MS = 15 * 60_000;

export interface ProviderRateLimitWatchDeps {
  findings: Pick<ProviderSyncFindingService, 'raiseProviderRateLimited' | 'resolveProviderRateLimited'>;
  /** The Provider rows, read when an answer ends a streak: the Provider's id to resolve under. */
  providers: Pick<ProviderSettingsRepository, 'findIdsByCodes'>;
  /** The sport leagues a provider's sync creates events for, each with its mapping and its provider league's pace. */
  syncedLeagues: () => Promise<readonly Pick<EventSyncedLeague, 'id' | 'eventsMapping' | 'providerLeaguePace'>[]>;
  /**
   * The unit of work each of its writes commits in (#3683): it runs on a provider call's ending,
   * outside any request or job, where the app's client refuses a write that opens none.
   */
  unitOfWork: Pick<UnitOfWork, 'run'>;
  /** How often a refusing Provider's leagues are read for a severity that changed. */
  recheckMs: number;
  now: Clock;
  logger?: FastifyBaseLogger;
}

interface Streak {
  /** When the Provider began turning every call away; null while it answers. */
  since: number | null;
  /** The severity raised so far on each league, by sport league id. */
  raised: Map<string, ProviderSyncFindingSeverity>;
  /** How far into the streak the leagues were last read; -1 before the first read. */
  checkedMs: number;
  /** Whether a finding may be open: true at start, for what an earlier task left. */
  mayHaveOpen: boolean;
  /** The Provider's database work, one piece after another. */
  work: Promise<void>;
}

export class ProviderRateLimitWatch {
  private readonly streaks = new Map<ProviderCode, Streak>();

  constructor(private readonly deps: ProviderRateLimitWatchDeps) {}

  /** What the provider's call policy tells of each call's ending. */
  observerFor(code: ProviderCode): ProviderRateLimitObserver {
    return {
      refused: () => { this.refused(code); },
      answered: () => { this.answered(code); },
    };
  }

  /** Resolves once the database work already queued is done: the app waits on it as it shuts down. */
  async settled(): Promise<void> {
    await Promise.all([...this.streaks.values()].map((streak) => streak.work));
  }

  private streakOf(code: ProviderCode): Streak {
    let streak = this.streaks.get(code);
    if (streak === undefined) {
      streak = { since: null, raised: new Map(), checkedMs: -1, mayHaveOpen: true, work: Promise.resolve() };
      this.streaks.set(code, streak);
    }
    return streak;
  }

  private now(): number {
    return this.deps.now().getTime();
  }

  private refused(code: ProviderCode): void {
    const streak = this.streakOf(code);
    const now = this.now();
    streak.since ??= now;
    const since = streak.since;
    const elapsedMs = now - since;
    if (!isCheckDue(streak.checkedMs, elapsedMs, this.deps.recheckMs)) return;
    streak.checkedMs = elapsedMs;
    this.queue(code, streak, async () => {
      try {
        await this.raise(code, streak, since, elapsedMs);
      } catch (error) {
        // The next refusal tries again, if it is still the same streak.
        if (streak.since === since) streak.checkedMs = -1;
        throw error;
      }
    });
  }

  private answered(code: ProviderCode): void {
    const streak = this.streakOf(code);
    if (streak.since === null && !streak.mayHaveOpen) return;
    streak.since = null;
    streak.raised.clear();
    streak.checkedMs = -1;
    streak.mayHaveOpen = false;
    this.queue(code, streak, async () => {
      const providerId = (await this.deps.providers.findIdsByCodes([code])).get(code);
      if (providerId === undefined) return;
      const resolved = await this.deps.unitOfWork.run(() => this.deps.findings.resolveProviderRateLimited({ id: providerId, code }));
      if (resolved > 0) {
        this.deps.logger?.info(
          { action: 'ingestion.syncFinding.providerRateLimitEnded', providerId, resolved },
          'A provider that was rate limiting answered again',
        );
      }
    });
  }

  /**
   * Raises each of the Provider's leagues whose severity the streak begun at `since` has changed.
   * Work queued for a streak that has since ended is dropped, before the read and after it, so a
   * flapping Provider's old raise never lands on, or is recorded against, the next streak.
   */
  private async raise(code: ProviderCode, streak: Streak, since: number, elapsedMs: number): Promise<void> {
    if (streak.since !== since) return;
    let provider: ProviderRowRef | null = null;
    const changed: { sportLeagueId: string; severity: ProviderSyncFindingSeverity }[] = [];
    for (const league of await this.deps.syncedLeagues()) {
      const mapping = league.eventsMapping;
      const pace = league.providerLeaguePace;
      if (mapping.providerCode !== code || !mapping.providerIsEnabled || !pace.isEnabled) continue;
      provider = providerRowOf(mapping);
      const severity = severityAfter(elapsedMs, pace.quietAfterMinutes);
      if (severity === null || streak.raised.get(league.id) === severity) continue;
      changed.push({ sportLeagueId: league.id, severity });
    }
    if (provider === null || changed.length === 0) return;
    // The streak ended while the leagues were read: its answer resolves, and nothing is raised.
    if (streak.since !== since) return;
    const leagues = { provider, leagues: changed };
    await this.deps.unitOfWork.run(() => this.deps.findings.raiseProviderRateLimited(leagues));
    // An answer during the write queues its resolve after this; the next streak starts from nothing.
    if (streak.since !== since) return;
    for (const league of changed) streak.raised.set(league.sportLeagueId, league.severity);
    streak.mayHaveOpen = true;
  }

  private queue(code: ProviderCode, streak: Streak, work: () => Promise<void>): void {
    streak.work = streak.work.then(work).catch((error: unknown) => {
      this.deps.logger?.error(
        { action: 'ingestion.syncFinding.providerRateLimitFailed', providerCode: code, error: errorMessage(error) },
        'Could not record a provider\'s rate limiting as a sync finding',
      );
    });
  }
}

/**
 * Whether a refusal this far into the streak reads the leagues: none until the first
 * recheck is due, then at most one per recheck, so a short burst of 429s reads nothing and a long one
 * reads steadily whatever each league's quiet threshold is.
 */
function isCheckDue(checkedMs: number, elapsedMs: number, recheckMs: number): boolean {
  return elapsedMs >= recheckMs && (checkedMs < 0 || elapsedMs - checkedMs >= recheckMs);
}

/** ERROR at the league's quiet threshold, WARNING after a quarter of an hour, else nothing yet. */
function severityAfter(elapsedMs: number, quietAfterMinutes: number): ProviderSyncFindingSeverity | null {
  if (elapsedMs >= quietAfterMinutes * 60_000) return ProviderSyncFindingSeverity.ERROR;
  if (elapsedMs >= PROVIDER_RATE_LIMITED_WARNING_AFTER_MS) return ProviderSyncFindingSeverity.WARNING;
  return null;
}

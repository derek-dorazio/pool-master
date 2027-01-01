/**
 * What waits on final box scores (#2670): a contest picking players settles only once every final
 * Game of its covered slots has had a box score read begun after the Game was final, written and
 * scored (`SportEventRoundMatchGame.finalBoxScoreAt`), never on the stats the last in-play read
 * caught; and the player tier sets built from ratings as of a slot wait for that slot's (#2688).
 *
 * While it waits, each try asks for an immediate box score read of the events with Games still
 * waiting (`SYNC_EVENT_BOX_SCORES`, one held per event by its dedupe key), so the wait is
 * usually seconds to minutes, not a poll interval. Past the Game's provider league's
 * `finalBoxScoreWaitMinutes` after its final, FINAL_BOX_SCORE_MISSING tells a root admin, naming
 * the Game, and the contest keeps waiting; a league whose provider has no player stats has
 * PROVIDER_PLAN_HAS_NO_STATS open too, which says why. Once nothing waits, the slots' findings
 * resolve.
 *
 * A test event's Games are not waited on: their box scores are a root admin's, never read from a
 * feed (domain-model-concepts §4 *Not in the model*), so they are as final as they will be.
 */

import type { BoxScoreWaitSettings, FinalBoxScoreAwaitedGame, GamePlayerStatRepository, ProviderSettingsRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../../core/clock';
import { MINUTE_MS, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, syncsOnSchedule, type BackgroundJobRequest, type JobStartedAs, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import type { JobDoor, JobRequests } from '../../background-jobs/background-job-queue';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { syncEventBoxScoresJob } from './event-box-score-sync-job';

/** The wait's part of the system config, which the composition root hands it. */
export interface FinalBoxScoreWaitTuning {
  /** How soon a waiting contest looks again while its Games' wait has not run out: the read it asked for is usually done by then. */
  readonly checkMs: number;
  /** How soon it looks again once a Game's wait has run out and a root admin has been told. */
  readonly overdueCheckMs: number;
}

export interface FinalBoxScoreWaitDeps {
  stats: Pick<GamePlayerStatRepository, 'findFinalBoxScoreAwaitedGames'>;
  /** Which provider mapping each league's box score sync reads (sport catalog). */
  sportLeagues: Pick<SportLeagueRepository, 'findMappingsSyncing'>;
  /** How long that provider league's final box score is waited for (providers). */
  providers: Pick<ProviderSettingsRepository, 'findBoxScoreWaits'>;
  /**
   * The wait's own schedule door (#4529): it asks for the same read on every look, so a read that
   * fails is not tried again by the queue; the next look asks again.
   */
  jobs: JobRequests & JobDoor<typeof JobStartedAs.SCHEDULE_RUN>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfSeasonSlots'>;
  tuning: FinalBoxScoreWaitTuning;
  now: Clock;
}

/**
 * What a job still waits on: how many Games, when to look again, and the box score reads it asks
 * for. The job answers the reads with its wait (`QueuesJobs`), and the runner queues them.
 */
export interface FinalBoxScoreWaiting {
  games: number;
  recheckAt: Date;
  readJobs: readonly BackgroundJobRequest[];
}

/** A waiting Game with the provider its league's box score sync reads; null when none syncs them. */
type WaitingGame = FinalBoxScoreAwaitedGame & {
  /** `providerGameId` is the provider's own id for the Game, at that mapping; null when it has none (#2678). */
  provider: (BoxScoreWaitSettings & { providerGameId: string | null }) | null;
};

/** Whether a Game's wait has run out: past its provider league's wait after its final, or no provider reads it at all. */
function isOverdue(game: WaitingGame, now: Date): boolean {
  return game.provider === null || now.getTime() >= game.completedAt.getTime() + game.provider.waitMinutes * MINUTE_MS;
}

export class FinalBoxScoreWait {
  constructor(private readonly deps: FinalBoxScoreWaitDeps) {}

  /**
   * Whether work on these Season slots still waits on a final box score: null when
   * none of their final Games does (their findings of the kind resolve), else what it waits on,
   * with the reads to ask for, having told a root admin of the Games past their wait.
   */
  async waitingOn(seasonSlotIds: readonly string[]): Promise<FinalBoxScoreWaiting | null> {
    const awaited = await this.deps.stats.findFinalBoxScoreAwaitedGames(seasonSlotIds);
    if (awaited.length === 0) {
      await this.deps.findings.resolveOfSeasonSlots({ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, seasonSlotIds });
      return null;
    }
    const games = await this.withProviders(awaited);
    const now = this.deps.now();
    const overdue = games.filter((game) => isOverdue(game, now));
    await this.deps.findings.raise(overdue.map(missingFinding));
    const every = overdue.length > 0 ? this.deps.tuning.overdueCheckMs : this.deps.tuning.checkMs;
    return { games: games.length, recheckAt: new Date(now.getTime() + every), readJobs: this.readJobs(games) };
  }

  /** The Games with their leagues' box score provider: one call to each owner, however many Games. */
  private async withProviders(games: readonly FinalBoxScoreAwaitedGame[]): Promise<WaitingGame[]> {
    const mappingOf = await this.deps.sportLeagues.findMappingsSyncing([...new Set(games.map((game) => game.sportLeagueId))], ProviderSyncKind.BOX_SCORES);
    const waitOf = await this.deps.providers.findBoxScoreWaits([...mappingOf.values()].map((mapping) => mapping.providerLeagueId));
    return games.map((game) => {
      const mapping = mappingOf.get(game.sportLeagueId);
      const wait = mapping === undefined ? undefined : waitOf.get(mapping.providerLeagueId);
      if (mapping === undefined || wait === undefined) return { ...game, provider: null };
      const providerGameId = game.providerIds.find((each) => each.sportLeagueProviderMappingId === mapping.id)?.externalId ?? null;
      return { ...game, provider: { ...wait, providerGameId } };
    });
  }

  /**
   * One read per event of its waiting Games, at the league's provider. A Game no provider reads asks
   * for none, nor does one whose provider's syncs start on load: its box score comes with a loaded
   * document, and the overdue finding is what tells a root admin to load it (#3393).
   */
  private readJobs(games: readonly WaitingGame[]): BackgroundJobRequest[] {
    const byEvent = new Map<string, { sportLeagueId: string; providerCode: NonNullable<WaitingGame['provider']>['providerCode']; gameIds: string[] }>();
    for (const game of games) {
      if (game.provider === null || !syncsOnSchedule(game.provider.syncStart)) continue;
      const event = byEvent.get(game.sportEventId) ?? { sportLeagueId: game.sportLeagueId, providerCode: game.provider.providerCode, gameIds: [] };
      event.gameIds.push(game.sportEventRoundMatchGameId);
      byEvent.set(game.sportEventId, event);
    }
    return [...byEvent].map(([sportEventId, event]) => syncEventBoxScoresJob(this.deps.jobs, {
      sportLeagueId: event.sportLeagueId,
      sportEventId,
      sportEventRoundMatchGameIds: event.gameIds,
    }, {}));
  }
}

function missingFinding(game: WaitingGame): ProviderSyncFindingRaise {
  return {
    kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING,
    severity: ProviderSyncFindingSeverity.ERROR,
    sportLeagueId: game.sportLeagueId,
    sportEventId: game.sportEventId,
    seasonSlotId: game.seasonSlotId,
    providerId: game.provider?.providerId ?? null,
    providerValue: game.provider?.providerGameId ?? null,
    providerValueName: null,
  };
}

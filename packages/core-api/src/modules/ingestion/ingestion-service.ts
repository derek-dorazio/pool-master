/**
 * IngestionService — the root-admin operations over sports-data ingestion: the provider
 * list, sync submissions and their history, competitors a provider could not match, and the
 * provider catalog browse.
 *
 * Reads and writes go through ports. The live provider state (health, catalog, the
 * competitors a provider reports) comes from the provider registry, not from storage.
 */

import { type ProviderCode,
  eventFeedRef,
  feedEventIdOf,
  eventSyncKindsOf,
  type EventFeedRef,
  JobErrorType,
  JobTrigger,
  SportEventStatus,
  type ProviderHealthStatus,
  type Sport,
  type ProviderSyncRun,
  type ProviderSyncRunWithDetails,
  type ProviderSettings,
  providerHealthOfRuns, itemAt, type CodedError } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ApiErrorCode } from '@poolmaster/contract';
import type {
  BackgroundJobRepository,
  BackgroundJobScopeCount,
  ProviderSettingsRepository,
  ProviderSyncRunRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import type { ProviderRegistry } from './core/provider-registry';
import type { SportDataProvider } from './core/provider-interface';
import { SyncOrchestrator, type EventSyncKind } from './core/sync-orchestrator';
import { ProviderSyncRunLedger } from './persistence/provider-sync-run-ledger';
import type { JobRequests, JobWake } from '../background-jobs/background-job-queue';
import { eventSyncJob, EventSyncOf } from './event-sync-job-requests';
import type { ProviderWebhookSwitch } from './provider-webhook-switch';
import { yearClosedRefusal, type ChampionshipYearFrozenRead } from '../championship/year-open';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** The window the provider list counts rate-limited jobs over (#1881). */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProviderSummary {
  providerCode: ProviderCode;
  providerName: string;
  /** From its sync runs of the last hour; null, with the error rate, when none finished (#1999). */
  status: ProviderHealthStatus | null;
  errorRate: number | null;
  lastEventAt: Date | null;
  activeEventCount: number;
  /** The request rate its adapter holds to, a minute; null when the adapter does not pace itself. */
  requestsPerMinute: number | null;
  /** Whether its webhooks are on: switched on for it and its signing secret set. */
  webhooksEnabled: boolean;
  /** The active, synced sport leagues any of whose sync kinds reads it (`countSyncedByProvider`). */
  syncedSportLeagueCount: number;
  /** Its jobs that ended on its rate limit, or wait to retry after it, in the last 24 hours (#1881). */
  rateLimitedJobsLast24h: number;
  /** Its Provider row and leagues, with whether its signing secret is set. */
  settings: ProviderSettings & { webhookSecretSet: boolean };
}

export interface ProviderManualSyncSubmissionResult {
  sport: Sport;
  eventId: string;
  requestedKinds: EventSyncKind[];
  submittedAt: Date;
  syncRuns: ProviderSyncRun[];
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A manual sync asked of a provider that is not running here (404 SPORT_PROVIDER_NOT_FOUND). */
class SportProviderNotFoundError extends Error {
  readonly code: ApiErrorCode = 'SPORT_PROVIDER_NOT_FOUND';
  readonly statusCode = 404;

  constructor(sport: Sport, providerCode: ProviderCode) {
    super(`Provider ${providerCode}, which syncs this ${sport} event, is not running here`);
    this.name = 'SportProviderNotFoundError';
  }
}

export class ProviderSyncRunNotFoundError extends Error {
  constructor(syncRunId: string) {
    super(`No sync run ${syncRunId}`);
    this.name = 'ProviderSyncRunNotFoundError';
  }
}

/**
 * A manual sync of one of our events (#2004) that no provider can read (409 EVENT_NOT_LINKED: its
 * league's sync of the kind is turned off, or its provider has no id for it or its Season), that
 * does not exist (404 EVENT_NOT_FOUND), or that asks for a kind the event cannot run now (422
 * EVENT_SYNC_KIND_UNAVAILABLE, #2238: `eventSyncKindsOf`).
 */
class SportEventNotSyncedError extends Error {
  constructor(
    message: string,
    readonly code: 'EVENT_NOT_FOUND' | 'EVENT_NOT_LINKED' | 'EVENT_SYNC_KIND_UNAVAILABLE' | 'EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS',
    readonly statusCode: 404 | 409 | 422,
  ) {
    super(message);
    this.name = 'SportEventNotSyncedError';
  }
}

/** An event as a root admin's Sync now reads it: whether its syncs can run now and the provider each reads. */
export type SyncableEvent = Parameters<typeof eventSyncKindsOf>[0] & Parameters<typeof eventFeedRef>[0] & { readonly id: string };

/**
 * Whether a root admin's Sync now of these kinds runs for one of our events (#2004, #3502): the one
 * answer Sync now refuses by and an admin override's removal offers the feed's sync by. It runs
 * where every kind's sync reads the same provider, the event can run each kind now (#2238), that
 * provider is running here (#3383), the event has an id there to be read by (#2338) and its
 * championship year still takes changes (#4017): a sync of a closed one would write nothing.
 */
export type EventSyncCheck =
  | { readonly runs: true; readonly provider: SportDataProvider; readonly eventId: string }
  | { readonly runs: false; readonly refusal: SportEventNotSyncedError | CodedError<'CHAMPIONSHIP_YEAR_CLOSED'> }
  | { readonly runs: false; readonly refusal: 'PROVIDER_NOT_RUNNING'; readonly providerCode: ProviderCode };

/**
 * Where a root admin's sync of these kinds reads one of our events at its provider (#2004, #2338),
 * or why it cannot: for an event no provider syncs, or whose league syncs one of the kinds from
 * none (409 EVENT_NOT_LINKED); for kinds that read different providers (422
 * EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS, #3288), since one Sync now reads the event at one
 * provider; and for a kind it cannot run now (409 EVENT_SYNC_KIND_UNAVAILABLE, #2238), the same
 * rule its DTO's `syncKinds` answers.
 */
function syncFeedRefOf(event: SyncableEvent, kinds: readonly EventSyncKind[], now: Date): EventFeedRef | SportEventNotSyncedError {
  const feedRefs = kinds.map((kind) => eventFeedRef(event, kind));
  const feedRef = feedRefs[0];
  if (feedRef === undefined || feedRefs.some((each) => each === undefined)) {
    return new SportEventNotSyncedError(`Sport event ${event.id} is synced by no provider for ${kinds.join(', ')}, so nothing syncs it.`, 'EVENT_NOT_LINKED', 409);
  }
  if (feedRefs.some((each) => each?.providerCode !== feedRef.providerCode)) {
    return new SportEventNotSyncedError(
      `Sport event ${event.id}'s ${kinds.join(', ')} syncs read different providers: sync them one at a time.`,
      'EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS',
      422,
    );
  }
  const available = eventSyncKindsOf(event, now);
  const unavailable = kinds.filter((kind) => !available.includes(kind));
  if (unavailable.length > 0) {
    return new SportEventNotSyncedError(
      `Sport event ${event.id} cannot run a ${unavailable.join(', ')} sync while it is ${event.status}${event.status === SportEventStatus.COMPLETED ? ' and past its correction window' : ''}.`,
      'EVENT_SYNC_KIND_UNAVAILABLE',
      422,
    );
  }
  return feedRef;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface IngestionServiceDependencies {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  registry: ProviderRegistry;
  sportEvents: Pick<SportEventRepository, 'findFeedScope' | 'findLinks' | 'findSyncDetail' | 'summarizeByProviders'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'countFinishedByProvider' | 'create' | 'createWithJob' | 'failInterrupted' | 'findByBackgroundJobIds' | 'findById' | 'findInProgressOfJob' | 'findManyByIds' | 'findSubmittedOfJob' | 'move'>;
  /** The synced sport leagues, counted per provider on the provider list. */
  sportLeagues: Pick<SportLeagueSyncReads, 'countSyncedByProvider' | 'findEventsProviderCodes'>;
  /** The Provider rows (#1997). */
  providerSettings: Pick<ProviderSettingsRepository, 'findAll'>;
  /** Whether each provider's webhooks are on, and its secret set. */
  webhooks: Pick<ProviderWebhookSwitch, 'isOn' | 'isSecretSet'>;
  /** Background jobs that hit a provider's rate limit, counted per provider on the provider list. */
  jobHistory: Pick<BackgroundJobRepository, 'countByScope'>;
  now: Clock;
  syncOrchestrator?: Pick<SyncOrchestrator, 'normalizeRequest'>;
  syncRunLedger?: ProviderSyncRunLedger;
  /** Queues the job that runs a manual event sync's submitted runs (#1441). */
  jobs: JobRequests & JobWake;
  logger?: FastifyBaseLogger;
}

/**
 * The root admin's ingestion operations: providers, sync submissions and history, unmatched
 * competitors.
 */
export class IngestionService {
  private readonly years: ChampionshipYearFrozenRead;
  private readonly registry: ProviderRegistry;
  private readonly sportEvents: Pick<SportEventRepository, 'findFeedScope' | 'findLinks' | 'findSyncDetail' | 'summarizeByProviders'>;
  private readonly syncRuns: Pick<ProviderSyncRunRepository, 'countFinishedByProvider' | 'findById'>;
  private readonly sportLeagues: Pick<SportLeagueSyncReads, 'countSyncedByProvider' | 'findEventsProviderCodes'>;
  private readonly providerSettings: Pick<ProviderSettingsRepository, 'findAll'>;
  private readonly webhooks: Pick<ProviderWebhookSwitch, 'isOn' | 'isSecretSet'>;
  private readonly jobHistory: Pick<BackgroundJobRepository, 'countByScope'>;
  private readonly now: Clock;
  private readonly syncOrchestrator: Pick<SyncOrchestrator, 'normalizeRequest'>;
  private readonly syncRunLedger: ProviderSyncRunLedger;
  private readonly jobs: JobRequests & JobWake;
  private readonly logger?: FastifyBaseLogger;

  constructor(deps: IngestionServiceDependencies) {
    this.years = deps.years;
    this.registry = deps.registry;
    this.sportEvents = deps.sportEvents;
    this.syncRuns = deps.syncRuns;
    this.sportLeagues = deps.sportLeagues;
    this.providerSettings = deps.providerSettings;
    this.webhooks = deps.webhooks;
    this.jobHistory = deps.jobHistory;
    this.now = deps.now;
    this.jobs = deps.jobs;
    this.logger = deps.logger;
    this.syncOrchestrator = deps.syncOrchestrator ?? new SyncOrchestrator({ now: deps.now });
    this.syncRunLedger = deps.syncRunLedger ?? new ProviderSyncRunLedger(deps.syncRuns, deps.now, deps.logger);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Every provider that has a row, with its health from its own sync runs of the last hour (#1999):
   * no route calls a provider live.
   */
  async listProviders(): Promise<ProviderSummary[]> {
    // Each provider is listed from its row, read now (#3383); an adapter built without a row is not a provider here.
    const rows = await this.providerSettings.findAll();
    const providerCodes = rows.map((row) => row.code);
    const [eventSummaries, syncedLeagueCounts, rateLimited, runCounts] = await Promise.all([
      this.sportEvents.summarizeByProviders(providerCodes),
      this.sportLeagues.countSyncedByProvider(),
      this.jobHistory.countByScope({ errorType: JobErrorType.RATE_LIMITED, since: new Date(this.now().getTime() - DAY_MS) }),
      this.syncRuns.countFinishedByProvider(new Date(this.now().getTime() - HOUR_MS)),
    ]);
    const runCountsByProvider = new Map(runCounts.map((counts) => [counts.providerId, counts]));
    const rateLimitedCounts = await this.countPerProvider(rateLimited);
    const summaries = rows.map((row): ProviderSummary => {
      const providerCode = row.code;
      const health = providerHealthOfRuns(runCountsByProvider.get(row.id));
      const events = eventSummaries.get(providerCode);
      return {
        providerCode,
        providerName: row.name,
        status: health.status,
        errorRate: health.errorRate,
        lastEventAt: events?.lastChangedAt ?? null,
        activeEventCount: events?.activeEventCount ?? 0,
        requestsPerMinute: row.connection?.requestsPerMinute ?? null,
        webhooksEnabled: this.webhooks.isOn(row),
        syncedSportLeagueCount: syncedLeagueCounts.get(providerCode) ?? 0,
        rateLimitedJobsLast24h: rateLimitedCounts.get(providerCode) ?? 0,
        settings: { ...row, webhookSecretSet: this.webhooks.isSecretSet(row.code) },
      };
    });
    return summaries.sort((a, b) => a.providerName.localeCompare(b.providerName));
  }

  /**
   * Job counts per provider (#1881): a sport league's own jobs belong to the provider that syncs
   * the league, and an event's jobs to the provider the event is
   * linked to, each read in one query for all the leagues or events these jobs name. A job on
   * neither, on an unsynced league or on an event no longer there counts for none.
   */
  private async countPerProvider(scopes: readonly BackgroundJobScopeCount[]): Promise<Map<ProviderCode, number>> {
    const eventIds = [...new Set(scopes.flatMap((scope) => (scope.sportEventId ? [scope.sportEventId] : [])))];
    const sportLeagueIds = [...new Set(scopes.flatMap((scope) => (scope.sportEventId === null && scope.sportLeagueId !== null ? [scope.sportLeagueId] : [])))];
    const [links, leagueProviders] = await Promise.all([this.sportEvents.findLinks(eventIds), this.sportLeagues.findEventsProviderCodes(sportLeagueIds)]);
    const eventProviders = new Map(links.map((link) => [link.id, link.providerCode]));
    const counts = new Map<ProviderCode, number>();
    for (const scope of scopes) {
      const providerCode = scope.sportEventId
        ? eventProviders.get(scope.sportEventId)
        : scope.sportLeagueId ? leagueProviders.get(scope.sportLeagueId) : undefined;
      if (providerCode) {
        counts.set(providerCode, (counts.get(providerCode) ?? 0) + scope.count);
      }
    }
    return counts;
  }

  /** One run with its detailed diagnostics, which the list leaves out (#1174). */
  async getSyncRun(syncRunId: string): Promise<ProviderSyncRunWithDetails> {
    const run = await this.syncRuns.findById(syncRunId);
    if (!run) throw new ProviderSyncRunNotFoundError(syncRunId);
    return run;
  }

  /**
   * Whether a root admin's Sync now of these kinds runs for the event now (`EventSyncCheck`): the
   * one answer `syncSportEvent` refuses by and an admin override's removal offers the feed's sync by
   * (#3502). The one provider the kinds' syncs read (#2073, #3288), with its row as it is now
   * (#3383): a provider switched off is not running. Every kind reads that provider, so the first
   * kind's feed scope stands for them all; each queued job reads its own kind's scope again when it
   * runs. The event is read there by its own id, or its Season's provider id and its slots' codes
   * (#2338).
   */
  async eventSyncCheckOf(event: SyncableEvent, kinds: readonly EventSyncKind[]): Promise<EventSyncCheck> {
    const feedRef = syncFeedRefOf(event, kinds, this.now());
    if (feedRef instanceof SportEventNotSyncedError) return { runs: false, refusal: feedRef };
    if (await this.years.isFrozen({ sportEventId: event.id })) return { runs: false, refusal: yearClosedRefusal(`sport event ${event.id}`) };
    const feedScope = await this.sportEvents.findFeedScope(event.id, feedRef.providerCode, itemAt(kinds, 0, 'sync kind'));
    const provider = this.registry.forEvent(feedScope);
    if (provider === null) return { runs: false, refusal: 'PROVIDER_NOT_RUNNING', providerCode: feedRef.providerCode };
    const eventId = feedEventIdOf(feedRef, feedScope);
    if (eventId === null) {
      return { runs: false, refusal: new SportEventNotSyncedError(`Sport event ${event.id} has no id at its provider and no Season provider id to read it by.`, 'EVENT_NOT_LINKED', 409) };
    }
    return { runs: true, provider, eventId };
  }

  /**
   * A root admin's Sync now on one of our events (#2004): the requested sync kinds of the event at its
   * league's provider, by its own id there, or its Season's provider id for an event found by Season
   * and slot (`feedEventIdOf`, #2338). Each kind's run is submitted with the event sync
   * job that runs it (#2009), the same job the sync tick and a webhook queue, in one transaction.
   */
  async syncSportEvent(
    sportEventId: string,
    kinds: readonly EventSyncKind[],
    rootAdminUserId: string,
    rootAdminEmail: string,
  ): Promise<ProviderManualSyncSubmissionResult> {
    const event = await this.sportEvents.findSyncDetail(sportEventId);
    if (!event) throw new SportEventNotSyncedError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    const check = await this.eventSyncCheckOf(event, kinds);
    if (!check.runs) {
      if (check.refusal !== 'PROVIDER_NOT_RUNNING') throw check.refusal;
      this.logger?.error({ sport: event.sport, providerCode: check.providerCode, sportEventId }, 'Manual event sync was requested without a configured provider');
      throw new SportProviderNotFoundError(event.sport, check.providerCode);
    }
    const { provider, eventId } = check;
    const scope = { type: 'EVENT', sport: event.sport, providerCode: provider.providerCode, eventId } as const;
    const actor = { type: 'ROOT_ADMIN', userId: rootAdminUserId, email: rootAdminEmail } as const;
    const requestedKinds = this.syncOrchestrator.normalizeRequest({ source: 'MANUAL', actor, scope: { ...scope, kinds } }).scope.kinds;
    const submittedAt = this.now();
    this.logger?.info({ sport: event.sport, sportEventId, requestedKinds, providerCode: provider.providerCode, rootAdminUserId }, 'Submitting manual event sync');
    const syncRuns: ProviderSyncRun[] = [];
    for (const kind of requestedKinds) {
      // One run and its job per requested sync kind, two at most.
      syncRuns.push(...await this.syncRunLedger.createSubmissionsWithJob({
        normalizedRequest: this.syncOrchestrator.normalizeRequest({ source: 'MANUAL', actor, scope: { ...scope, kinds: [kind] } }),
        providerCode: provider.providerCode,
        submittedAt,
        // Each run records the root admin's request, as its job does from the route's scope (#1861).
        trigger: JobTrigger.ADMIN,
        sportEventId: event.id,
        sportLeagueId: event.sportLeagueId,
        job: (runs) => eventSyncJob(this.jobs, kind, { of: EventSyncOf.SUBMITTED_RUN, sportEventId: event.id, syncRunId: requireSubmittedRun(runs).id }, {
        }),
      }));
    }
    this.jobs.queued();
    this.logger?.info({ sport: event.sport, sportEventId, providerCode: provider.providerCode, requestedKinds, syncRunIds: syncRuns.map((run) => run.id) }, 'Submitted manual event sync');
    return { sport: event.sport, eventId, requestedKinds, submittedAt, syncRuns };
  }
}

/** The one run a Sync now submits for one sync kind, which its job runs. */
function requireSubmittedRun(runs: readonly ProviderSyncRun[]): ProviderSyncRun {
  const run = runs.at(0);
  if (run === undefined || runs.length !== 1) throw new Error(`A Sync now of one kind submitted ${String(runs.length)} runs, not one`);
  return run;
}

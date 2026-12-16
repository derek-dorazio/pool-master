import { type ProviderCode,
  eventFeedRef,
  feedEventIdOf,
  JobTrigger,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  type BackgroundJobOutcome,
  type Sport } from '@poolmaster/shared/domain';
/**
 * The event sync jobs (#2009): SYNC_EVENT_FIELD and SYNC_EVENT_SCORES, one event's field or its
 * scores from the provider its league selects. The sync tick queues them on its schedule, a
 * provider's webhook queues the scores job (#1498), and a root admin's Sync now queues either
 * (#1441), so an event's feed runs one way whoever asks.
 *
 * A job carries only our own ids: the event, and the run a Sync now submitted. Where the event is
 * read at its provider is worked out when the job runs (`eventFeedRef`, `feedEventIdOf`): its own id
 * there, or its Season's provider id and its slots' codes (#2338), so a payload or dedupe key never
 * holds a provider's id and no job parses one. The Provider row it reads is the job's own column (#2040).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ProviderSyncRunRepository, SportEventRepository } from '@poolmaster/shared/db';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../background-jobs/background-job-runner';
import { jobDeferredUntilOf } from '../background-jobs/job-error-type';
import type { EventFeedSync, IngestionJobRecord } from './core/event-feed-sync';
import type { ProviderRegistry } from './core/provider-registry';
import { SyncOrchestrator, type EventSyncKind, type NormalizedSyncRequest } from './core/sync-orchestrator';
import { syncChangedRows } from './core/sync-write-diagnostics';
import { EventSyncOf, type EventSyncJobPayload } from './event-sync-job-requests';
import { SyncRunOutcomeUnrecordedError, type ProviderSyncRunLedger } from './persistence/provider-sync-run-ledger';

export interface EventSyncJobsDependencies {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findFeedScope'>;
  feeds: Pick<EventFeedSync, 'runEventSync'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'findManyByIds'>;
  syncRunLedger: Pick<ProviderSyncRunLedger, 'createSubmissions' | 'submittedRunOfJob' | 'executeFeedRun' | 'failInterruptedRuns' | 'failInterruptedRunsOfJob'>;
  registry: Pick<ProviderRegistry, 'forEvent'>;
  /** The ingestion schedule: a webhook's or the tick's scores job runs only while live scores are on. */
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  syncOrchestrator?: Pick<SyncOrchestrator, 'normalizeRequest'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

const NOTHING_CHANGED: BackgroundJobOutcome = { changedCount: 0 };

/** The handlers of the event field and scores sync jobs; every trigger queues these same jobs. */
export class EventSyncJobs {
  private readonly syncOrchestrator: Pick<SyncOrchestrator, 'normalizeRequest'>;
  private readonly now: Clock;

  constructor(private readonly deps: EventSyncJobsDependencies) {
    this.now = deps.now;
    this.syncOrchestrator = deps.syncOrchestrator ?? new SyncOrchestrator({ now: this.now });
  }

  /**
   * One event sync job: the event's feed of `kind`, recorded as a sync run. A Sync now's job runs
   * the run its admin submitted; any other records a run of its own, as the schedule's or the
   * webhook's, and runs only while its provider runs here (and, for scores, while live scores are
   * on). An event gone, synced by no provider any more, or with neither an id at its provider nor
   * a Season provider id to read it by, fails the job for good.
   */
  async run(kind: EventSyncKind, payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<BackgroundJobOutcome> {
    const event = await this.deps.sportEvents.findById(payload.sportEventId);
    if (!event) throw new PermanentBackgroundJobError(`Sport event ${payload.sportEventId} no longer exists`);
    // The event as the job's own kind's provider reads it (#3288).
    const feedRef = eventFeedRef(event, kind);
    if (feedRef === undefined) throw new PermanentBackgroundJobError(`Sport event ${event.id}'s ${kind} is synced by no provider any more`);
    // Its own id at the provider, or its Season's provider id and its slots' codes (#2338).
    const feedScope = await this.deps.sportEvents.findFeedScope(event.id, feedRef.providerCode, kind);
    const eventId = feedEventIdOf(feedRef, feedScope);
    if (eventId === null) throw new PermanentBackgroundJobError(`Sport event ${event.id} has no id at its provider and no Season provider id to read it by`);
    const scope = { sport: event.sport, providerCode: feedRef.providerCode, eventId };
    const feed = async () => this.deps.feeds.runEventSync({ ...scope, sportEventId: event.id, scope: feedScope, kinds: [kind] });

    if (payload.of === EventSyncOf.SUBMITTED_RUN) {
      return this.runSubmitted(payload.syncRunId, feed, context, { ...scope, kind, sportEventId: event.id });
    }
    if (this.deps.registry.forEvent(feedScope) === null) {
      this.deps.logger?.info({ ...scope, kind, sportEventId: event.id }, 'Skipped an event sync because its provider is not running here');
      return NOTHING_CHANGED;
    }
    if (kind === ProviderSyncKind.SCORES && !(await this.deps.schedule.getConfig()).SCORES.enabled) {
      this.deps.logger?.info({ ...scope, kind, sportEventId: event.id }, 'Skipped an event scores sync because live score syncs are off');
      return NOTHING_CHANGED;
    }
    if (context.attempt > 1) await this.deps.syncRunLedger.failInterruptedRunsOfJob(context.jobId);

    // The run a try the provider turned away left SUBMITTED for this one (#2617), or a new one.
    const deferred = await this.deps.syncRunLedger.submittedRunOfJob(context.jobId, kind);
    const normalizedRequest = this.normalized(context.trigger, { ...scope, kind });
    const syncRun = deferred ?? (await this.deps.syncRunLedger.createSubmissions({
      normalizedRequest,
      providerCode: feedRef.providerCode,
      submittedAt: this.now(),
      trigger: context.trigger,
      backgroundJobId: context.jobId,
      sportEventId: event.id,
      sportLeagueId: event.sportLeagueId,
    })).at(0);
    if (syncRun === undefined) throw new Error('The sync-run ledger created no run for an event sync');
    const record = await this.deps.syncRunLedger.executeFeedRun(syncRun, feed, { backgroundJobId: context.jobId });
    return { changedCount: syncChangedRows(record.writeDiagnostics) };
  }

  /**
   * The run a root admin's Sync now submitted (#1441). A run no longer SUBMITTED was started by an
   * earlier try of this job, so a retry skips it: the sync-run ledger makes the job idempotent. On
   * a retry, a run still IN_PROGRESS was left so by an earlier try that stopped mid-feed, or whose
   * failure could not be written (#1445): it is marked FAILED as interrupted, and not run again. A
   * feed that fails is recorded on its run; only a failure the ledger could not record fails the job.
   */
  private async runSubmitted(
    syncRunId: string,
    feed: () => Promise<IngestionJobRecord[]>,
    context: Pick<BackgroundJobContext, 'jobId' | 'attempt'>,
    scope: Record<string, unknown>,
  ): Promise<BackgroundJobOutcome> {
    const syncRun = (await this.deps.syncRuns.findManyByIds([syncRunId])).at(0);
    if (syncRun?.status === ProviderSyncRunStatus.IN_PROGRESS && context.attempt > 1) {
      await this.deps.syncRunLedger.failInterruptedRuns([syncRun]);
      return NOTHING_CHANGED;
    }
    if (syncRun?.status !== ProviderSyncRunStatus.SUBMITTED) {
      this.deps.logger?.info({ ...scope, syncRunId, status: syncRun?.status ?? null }, 'Skipped a Sync now run that is no longer submitted');
      return NOTHING_CHANGED;
    }
    try {
      const record = await this.deps.syncRunLedger.executeFeedRun(syncRun, feed, { backgroundJobId: context.jobId });
      return { changedCount: syncChangedRows(record.writeDiagnostics) };
    } catch (error) {
      // The provider turned the feed away for now (league model 1c): the ledger put the run back to
      // SUBMITTED, and the job is queued again for when the provider will answer, to run it then (#2617).
      if (jobDeferredUntilOf(error) !== null) throw error;
      if (error instanceof SyncRunOutcomeUnrecordedError) throw error;
      this.deps.logger?.error({ ...scope, syncRunId, error }, 'A Sync now feed failed; its run is marked FAILED');
      return NOTHING_CHANGED;
    }
  }

  /** The sync request a scheduled or webhook job records: the schedule's or the webhook's, by its trigger. */
  private normalized(trigger: JobTrigger, scope: { sport: Sport; providerCode: ProviderCode; eventId: string; kind: EventSyncKind }): NormalizedSyncRequest {
    const webhook = trigger === JobTrigger.WEBHOOK;
    return this.syncOrchestrator.normalizeRequest({
      source: webhook ? 'WEBHOOK' : 'SCHEDULED',
      actor: { type: 'SYSTEM', name: webhook ? 'webhook' : 'scheduler' },
      scope: { type: 'EVENT', sport: scope.sport, providerCode: scope.providerCode, eventId: scope.eventId, kinds: [scope.kind] },
    });
  }
}

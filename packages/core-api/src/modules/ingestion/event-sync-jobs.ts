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
 *
 * The field job fetches, then writes (#3005): the provider's answer is read with no unit of work
 * open, then the field, its games and the run's record commit in one, or none do. A failed read
 * is the run's outcome and ends the job; a failed write fails the run and the job, to be tried
 * again. The scores job still commits each write (`JOB_COMMITS_EACH_WRITE`).
 */

import { type ProviderCode,
  eventFeedRef,
  feedEventIdOf,
  JobTrigger,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  type BackgroundJobOutcome,
  type Sport } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ProviderSyncRunRepository, SportEventRepository } from '@poolmaster/shared/db';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../background-jobs/background-job-runner';
import { jobDeferredUntilOf } from '../background-jobs/job-error-type';
import type { EventFeedSync, FetchedEventField, IngestionJobRecord } from './core/event-feed-sync';
import type { ProviderRegistry } from './core/provider-registry';
import { SyncOrchestrator, type EventSyncKind, type NormalizedSyncRequest } from './core/sync-orchestrator';
import { syncChangedRows } from './core/sync-write-diagnostics';
import { EventSyncOf, type EventSyncJobPayload } from './event-sync-job-requests';
import { SyncRunOutcomeUnrecordedError, type FetchingJobRunMarks, type MarkedFeedRun, type ProviderSyncRunLedger, type SubmissionInput } from './persistence/provider-sync-run-ledger';

export interface EventSyncJobsDependencies {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findFeedScope'>;
  feeds: Pick<EventFeedSync, 'runEventSync' | 'fetchEventField'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'findManyByIds'>;
  syncRunLedger: Pick<ProviderSyncRunLedger, 'createSubmissions' | 'submittedRunOfJob' | 'executeFeedRun' | 'recordFeedRun' | 'failInterruptedRuns' | 'failInterruptedRunsOfJob'>;
  /** The field job's run marks (#3005): its run started, and failed, each committed at once apart from the job's writes. */
  runMarks: Pick<FetchingJobRunMarks, 'startFeed' | 'startFeedOfJob' | 'failInterrupted'>;
  registry: Pick<ProviderRegistry, 'forEvent'>;
  /** The ingestion schedule: a webhook's or the tick's scores job runs only while live scores are on. */
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  syncOrchestrator?: Pick<SyncOrchestrator, 'normalizeRequest'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

const NOTHING_CHANGED: BackgroundJobOutcome = { changedCount: 0 };
/** The write of a fetch that found nothing to do, or whose read failed: its run is already marked. */
const NOTHING_TO_WRITE: JobWrite = () => Promise.resolve(NOTHING_CHANGED);

/** The handlers of the event field and scores sync jobs; every trigger queues these same jobs. */
export class EventSyncJobs {
  private readonly syncOrchestrator: Pick<SyncOrchestrator, 'normalizeRequest'>;
  private readonly now: Clock;

  constructor(private readonly deps: EventSyncJobsDependencies) {
    this.now = deps.now;
    this.syncOrchestrator = deps.syncOrchestrator ?? new SyncOrchestrator({ now: this.now });
  }

  /**
   * The SYNC_EVENT_SCORES job: the event's scores feed, recorded as a sync run. A Sync now's job
   * runs the run its admin submitted; any other records a run of its own, as the schedule's or the
   * webhook's, and runs only while its provider runs here and live scores are on. An event gone,
   * synced by no provider any more, or with neither an id at its provider nor a Season provider id
   * to read it by, fails the job for good.
   */
  async runScores(payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<BackgroundJobOutcome> {
    const kind = ProviderSyncKind.SCORES;
    const { event, feedRef, feedScope, scope } = await this.eventAtItsProvider(kind, payload.sportEventId);
    const feed = async () => this.deps.feeds.runEventSync({ ...scope, sportEventId: event.id, scope: feedScope });

    if (payload.of === EventSyncOf.SUBMITTED_RUN) {
      return this.runSubmitted(payload.syncRunId, feed, context, { ...scope, kind, sportEventId: event.id });
    }
    if (this.deps.registry.forEvent(feedScope) === null) {
      this.deps.logger?.info({ ...scope, kind, sportEventId: event.id }, 'Skipped an event sync because its provider is not running here');
      return NOTHING_CHANGED;
    }
    if (!(await this.deps.schedule.getConfig()).SCORES.enabled) {
      this.deps.logger?.info({ ...scope, kind, sportEventId: event.id }, 'Skipped an event scores sync because live score syncs are off');
      return NOTHING_CHANGED;
    }
    if (context.attempt > 1) await this.deps.syncRunLedger.failInterruptedRunsOfJob(context.jobId);

    // The run a try the provider turned away left SUBMITTED for this one (#2617), or a new one.
    const deferred = await this.deps.syncRunLedger.submittedRunOfJob(context.jobId, kind);
    const syncRun = deferred ?? (await this.deps.syncRunLedger.createSubmissions(this.submission(kind, event, feedRef.providerCode, scope.eventId, context))).at(0);
    if (syncRun === undefined) throw new Error('The sync-run ledger created no run for an event sync');
    const record = await this.deps.syncRunLedger.executeFeedRun(syncRun, feed, { backgroundJobId: context.jobId });
    return { changedCount: syncChangedRows(record.writeDiagnostics) };
  }

  /**
   * The SYNC_EVENT_FIELD job's fetch (#3005): starts its sync run and reads the event's detail from
   * its provider, writing none of the job's rows. A Sync now's job starts the run its admin
   * submitted; any other records a run of its own, and runs only while its provider runs here.
   *
   * The write it answers is the job's one unit of work: the field, the games its detail lists,
   * their findings and the run's COMPLETED commit with the job's outcome, or none of it stays, and
   * the run is marked FAILED after the rollback. A read the provider failed marks the run FAILED at
   * once and writes nothing; the job ends there, as the next scheduled sync reads again.
   */
  async fetchField(payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    const kind = ProviderSyncKind.FIELD;
    const { event, feedRef, feedScope, scope } = await this.eventAtItsProvider(kind, payload.sportEventId);
    const log = { ...scope, kind, sportEventId: event.id };

    let marked: MarkedFeedRun;
    if (payload.of === EventSyncOf.SUBMITTED_RUN) {
      // A run no longer SUBMITTED was started by an earlier try of this job, so a retry skips it;
      // one still IN_PROGRESS on a retry was left so by a try that stopped mid-feed (#1445).
      const syncRun = (await this.deps.syncRuns.findManyByIds([payload.syncRunId])).at(0);
      if (syncRun?.status === ProviderSyncRunStatus.IN_PROGRESS && context.attempt > 1) {
        await this.deps.runMarks.failInterrupted(syncRun);
        return NOTHING_TO_WRITE;
      }
      if (syncRun?.status !== ProviderSyncRunStatus.SUBMITTED) {
        this.deps.logger?.info({ ...log, syncRunId: payload.syncRunId, status: syncRun?.status ?? null }, 'Skipped a Sync now run that is no longer submitted');
        return NOTHING_TO_WRITE;
      }
      marked = await this.deps.runMarks.startFeed(syncRun, context);
    } else {
      if (this.deps.registry.forEvent(feedScope) === null) {
        this.deps.logger?.info(log, 'Skipped an event sync because its provider is not running here');
        return NOTHING_TO_WRITE;
      }
      marked = await this.deps.runMarks.startFeedOfJob(kind, () => this.submission(kind, event, feedRef.providerCode, scope.eventId, context), context);
    }

    let fetched: FetchedEventField;
    try {
      fetched = await this.deps.feeds.fetchEventField(scope.sport, scope.providerCode, scope.eventId, event.id, feedScope);
    } catch (error) {
      // The provider turned the read away for now (league model 1c): the run goes back to SUBMITTED
      // for the job's next try (#2617). Any other failure is on the run, FAILED; a Sync now's job
      // ends there, as its run will not be run again, and a job's own run is tried again.
      await marked.fail(error);
      if (payload.of !== EventSyncOf.SUBMITTED_RUN || jobDeferredUntilOf(error) !== null) throw error;
      this.deps.logger?.error({ ...log, syncRunId: marked.run.id, error }, 'A Sync now feed failed; its run is marked FAILED');
      return NOTHING_TO_WRITE;
    }
    if ('failed' in fetched) {
      await marked.failedReading(fetched.failed);
      this.deps.logger?.error({ ...log, syncRunId: marked.run.id }, 'An event field read failed; its run is marked FAILED');
      return NOTHING_TO_WRITE;
    }
    const { write } = fetched;
    return async () => {
      try {
        const record = await write();
        await this.deps.syncRunLedger.recordFeedRun(marked.run, marked.startedAt, record);
        return { changedCount: syncChangedRows(record.writeDiagnostics) };
      } catch (error) {
        // Marked once the job's unit of work has rolled back: the run was started before it, and still stands.
        await marked.fail(error);
        // A Sync now's run is not run again once FAILED, so its job ends here; a job's own run is tried again.
        if (payload.of === EventSyncOf.SUBMITTED_RUN) throw new PermanentBackgroundJobError(`Sync run ${marked.run.id}'s field write failed`, { cause: error });
        throw error;
      }
    };
  }

  /** The event as its `kind`'s provider reads it: its own id there, or its Season's provider id and its slots' codes (#2338, #3288). */
  private async eventAtItsProvider(kind: EventSyncKind, sportEventId: string) {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) throw new PermanentBackgroundJobError(`Sport event ${sportEventId} no longer exists`);
    const feedRef = eventFeedRef(event, kind);
    if (feedRef === undefined) throw new PermanentBackgroundJobError(`Sport event ${event.id}'s ${kind} is synced by no provider any more`);
    const feedScope = await this.deps.sportEvents.findFeedScope(event.id, feedRef.providerCode, kind);
    const eventId = feedEventIdOf(feedRef, feedScope);
    if (eventId === null) throw new PermanentBackgroundJobError(`Sport event ${event.id} has no id at its provider and no Season provider id to read it by`);
    return { event, feedRef, feedScope, scope: { sport: event.sport, providerCode: feedRef.providerCode, eventId } };
  }

  /** The run a scheduled or webhook job records for itself. */
  private submission(kind: EventSyncKind, event: { id: string; sport: Sport; sportLeagueId: string }, providerCode: ProviderCode, eventId: string, context: Pick<BackgroundJobContext, 'jobId' | 'trigger'>): SubmissionInput {
    return {
      normalizedRequest: this.normalized(context.trigger, { sport: event.sport, providerCode, eventId, kind }),
      providerCode,
      submittedAt: this.now(),
      trigger: context.trigger,
      backgroundJobId: context.jobId,
      sportEventId: event.id,
      sportLeagueId: event.sportLeagueId,
    };
  }

  /**
   * The scores run a root admin's Sync now submitted (#1441). A run no longer SUBMITTED was started by an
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

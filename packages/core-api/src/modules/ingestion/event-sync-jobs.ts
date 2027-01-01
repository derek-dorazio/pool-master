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
 * Each job fetches, then writes (#3005): the provider's answer is read with no unit of work open,
 * then what it writes and the run's record commit in one, or none do. A failed read and a
 * failed write each fail the run and the job alike, so the two records never disagree (#4494); what
 * runs the job again is its type's `rerunBy`, and a Sync now, whose run is not run again, is its admin's.
 */

import { type ProviderCode,
  eventFeedRef,
  feedEventIdOf,
  JobTrigger,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  type BackgroundJobOutcome,
  type ProviderEventScope,
  type Sport } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ProviderSyncRunRepository, SportEventRepository } from '@poolmaster/shared/db';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../background-jobs/background-job-runner';
import { jobDeferredUntilOf } from '../background-jobs/job-error-type';
import type { EventFeedSync, FetchedEventFeed } from './core/event-feed-sync';
import type { ProviderRegistry } from './core/provider-registry';
import { SyncOrchestrator, type EventSyncKind, type NormalizedSyncRequest } from './core/sync-orchestrator';
import { syncChangedRows } from './core/sync-write-diagnostics';
import { EventSyncOf, type EventSyncJobPayload } from './event-sync-job-requests';
import { type FetchingJobRunMarks, type MarkedFeedRun, type ProviderSyncRunLedger, type SubmissionInput } from './persistence/provider-sync-run-ledger';

export interface EventSyncJobsDependencies {
  sportEvents: Pick<SportEventRepository, 'findFeedReference' | 'findFeedScope'>;
  feeds: Pick<EventFeedSync, 'fetchEventScores' | 'fetchEventField'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'findManyByIds'>;
  syncRunLedger: Pick<ProviderSyncRunLedger, 'recordFeedRun'>;
  /** A job's run marks (#3005): its run started, and failed, each committed at once apart from the job's writes. */
  runMarks: Pick<FetchingJobRunMarks, 'startFeed' | 'startFeedOfJob' | 'failInterrupted'>;
  registry: Pick<ProviderRegistry, 'forEvent'>;
  /** The ingestion schedule: a webhook's or the tick's scores job runs only while live scores are on. */
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  syncOrchestrator?: Pick<SyncOrchestrator, 'normalizeRequest'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** How one kind's feed is read, and for the scores feed whether a job's own run goes ahead now. */
type EventFeedRead = {
  read(scope: { sport: Sport; providerCode: ProviderCode; eventId: string }, event: { id: string }, feedScope: ProviderEventScope | null): Promise<FetchedEventFeed>;
} & ({ runsNow?: undefined } | { runsNow(): Promise<boolean>; skipped: string });

const NOTHING_CHANGED: BackgroundJobOutcome = { changedCount: 0 };
/** The write of a fetch that found nothing to do: no run of its own to start, or a Sync now's run already taken. */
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
   * The SYNC_EVENT_SCORES job's fetch (#3005): starts its sync run and reads the event's live
   * scores from its provider, writing none of the job's rows. A Sync now's job starts the run its
   * admin submitted; any other records a run of its own, as the schedule's or the webhook's, and
   * runs only while its provider runs here and live scores are on. An event gone, synced by no
   * provider any more, or with neither an id at its provider nor a Season provider id to read it
   * by, fails the job for good.
   *
   * The write it answers is the job's one unit of work: the scores, what they derive, their
   * findings and the run's COMPLETED commit with the job's outcome, or none of it stays, and the
   * run is marked FAILED after the rollback.
   */
  fetchScores(payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    return this.fetchFeed(ProviderSyncKind.SCORES, payload, context, {
      runsNow: async () => (await this.deps.schedule.getConfig()).SCORES.enabled,
      skipped: 'Skipped an event scores sync because live score syncs are off',
      read: (scope, event, feedScope) => this.deps.feeds.fetchEventScores(scope.sport, scope.providerCode, scope.eventId, event.id, feedScope),
    });
  }

  /**
   * The SYNC_EVENT_FIELD job's fetch (#3005): starts its sync run and reads the event's detail from
   * its provider, writing none of the job's rows. A Sync now's job starts the run its admin
   * submitted; any other records a run of its own, and runs only while its provider runs here.
   *
   * The write it answers is the job's one unit of work: the field, the games its detail lists,
   * their findings and the run's COMPLETED commit with the job's outcome, or none of it stays, and
   * the run is marked FAILED after the rollback.
   */
  fetchField(payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    return this.fetchFeed(ProviderSyncKind.FIELD, payload, context, {
      read: (scope, event, feedScope) => this.deps.feeds.fetchEventField(scope.sport, scope.providerCode, scope.eventId, event.id, feedScope),
    });
  }

  /**
   * One event feed's fetch, the same for each kind: the run started, the provider read, and the
   * write answered for the job's unit of work. A read the provider failed marks the run FAILED at
   * once, writes nothing and fails the job of the provider's error; a write that fails rolls back,
   * then does the same. A Sync now's job fails for good, as its run is not run again; any other
   * fails as its type's `rerunBy` says.
   */
  private async fetchFeed(kind: EventSyncKind, payload: EventSyncJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>, feed: EventFeedRead): Promise<JobWrite> {
    const { event, feedRef, feedScope, scope } = await this.eventAtItsProvider(kind, payload.sportEventId);
    const log = { ...scope, kind, sportEventId: event.id };

    let marked: MarkedFeedRun;
    if (payload.of === EventSyncOf.SUBMITTED_RUN) {
      // A run no longer SUBMITTED was started by an earlier try of this job, so a retry skips it;
      // one still IN_PROGRESS on a retry was left so by a try that stopped mid-feed (#1445).
      const syncRun = (await this.deps.syncRuns.findManyByIds([payload.syncRunId])).at(0);
      if (syncRun?.status === ProviderSyncRunStatus.IN_PROGRESS && context.attempt > 1) {
        await this.deps.runMarks.failInterrupted(syncRun);
        throw new PermanentBackgroundJobError(`Sync run ${syncRun.id}'s ${kind} sync was interrupted before it finished`);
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
      if (feed.runsNow !== undefined && !(await feed.runsNow())) {
        this.deps.logger?.info(log, feed.skipped);
        return NOTHING_TO_WRITE;
      }
      marked = await this.deps.runMarks.startFeedOfJob(kind, () => this.submission(kind, event, feedRef.providerCode, scope.eventId, context), context);
    }

    let fetched: FetchedEventFeed;
    try {
      fetched = await feed.read(scope, event, feedScope);
    } catch (error) {
      // The provider turned the read away for now (league model 1c): the run goes back to SUBMITTED
      // for the job's next try (#2617). Any other failure is on the run, FAILED, and on the job.
      await marked.fail(error);
      throw jobDeferredUntilOf(error) === null ? this.failureOf(payload, `Sync run ${marked.run.id}'s ${kind} read failed`, error) : error;
    }
    if ('failed' in fetched) {
      await marked.failedReading(fetched.failed);
      throw this.failureOf(payload, `Sync run ${marked.run.id}'s ${kind} read failed`, fetched.error);
    }
    const { write } = fetched;
    return async () => {
      try {
        const record = await write();
        const feedRows = await this.deps.syncRunLedger.recordFeedRun(marked.run, marked.startedAt, record);
        return { changedCount: syncChangedRows(record.writeDiagnostics), feedRows };
      } catch (error) {
        // Marked once the job's unit of work has rolled back: the run was started before it, and still stands.
        await marked.fail(error);
        throw this.failureOf(payload, `Sync run ${marked.run.id}'s ${kind} write failed`, error);
      }
    };
  }

  /** What a job whose run FAILED fails of: the error itself, or for good on a Sync now, whose run is not run again once FAILED. */
  private failureOf(payload: EventSyncJobPayload, what: string, error: unknown): unknown {
    return payload.of === EventSyncOf.SUBMITTED_RUN ? new PermanentBackgroundJobError(what, { cause: error }) : error;
  }

  /** The event as its `kind`'s provider reads it: its own id there, or its Season's provider id and its slots' codes (#2338, #3288). */
  private async eventAtItsProvider(kind: EventSyncKind, sportEventId: string) {
    const event = await this.deps.sportEvents.findFeedReference(sportEventId);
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

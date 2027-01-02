/**
 * Activity (#1819): one read over every background job, for the root admin's Activity grid and
 * the same grid filtered to a sport league or an event. Nothing pages it: the grid holds
 * thousands of rows, and the filters narrow it. A queue-time window bounds every read: the past day
 * when it is not narrowed to a league or an event, and every job kept when it is.
 *
 * A read is four queries however many jobs it answers (five with a league: its events' ids
 * first): the jobs; then the sync runs those jobs ran, so a sync row opens its run's detail,
 * beside the events the jobs are about; then the sport leagues, the jobs' own and their events'.
 */

import type { Clock } from '../../core/clock';
import type {
  BackgroundJobClose,
  BackgroundJobRepository,
  JobItemRequeue,
  BackgroundJobTypeDefinitionReader,
  ProviderSyncRunRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import {
  CodedError, activityAttention,
  backgroundJobTypesNeedingAdmin,
  canCloseBackgroundJob,
  canRetryBackgroundJob,
  JOB_ITEM_NOT_DONE_STATUSES,
  jobRetryConsequence,
  JobItemStatus,
  type BackgroundJob,
  type BackgroundJobActivityFilter,
  BackgroundJobStatus,
  type BackgroundJobKind,
  type BackgroundJobType,
  type JobItem,
  type JobItemCounts,
  type JobRetryConsequence,
  type EventNameFields,
  onlyOne,
  ActivityWindow,
  DAY_MS,
  HOUR_MS,
} from '@poolmaster/shared/domain';
import type { JobRetry } from '../background-jobs/background-job-queue';

export interface ActivityFilters {
  sportLeagueId?: string;
  sportEventId?: string;
  /** How far back to read; the default for the scope when none is asked for. */
  window?: ActivityWindow;
}

/** What an Activity read answers: its jobs, and the window it read. */
export interface ActivityListing {
  window: ActivityWindow;
  jobs: ActivityJob[];
}

/** A sport league or event a job is about, as the grid names it. */
export interface ActivityScopeName {
  id: string;
  name: string;
}

/**
 * One job on the grid, with the ids of the sync runs it ran, oldest first, and the sport league
 * and event it is about: for a job on an event, the league is the event's.
 */
export interface ActivityJob {
  job: BackgroundJob;
  /** What the job is about, from its type's definition (#4422). */
  kind: BackgroundJobKind;
  syncRunIds: string[];
  sportLeague: ActivityScopeName | null;
  /** The event, named as every read names one (#2314). */
  sportEvent: ({ id: string } & EventNameFields) | null;
  /**
   * For a running job whose items are all waiting (#4552): when the earliest of them looks again.
   * Null for any other job, and for one with an item running or already due: nothing is working on the job until then.
   */
  waitingUntil: Date | null;
  /** Whether a root admin may run it, or its failed items, again (#2432, #4495): `canRetryBackgroundJob`. */
  canRetry: boolean;
  /** Whether a root admin may close it without running it again (#3309): `canCloseBackgroundJob`. */
  canClose: boolean;
}

/** One job as a root admin opens it (#4495): its row, how its items stand, and what a retry would do. */
export interface ActivityJobDetail {
  row: ActivityJob;
  /** Null for a job that lists no items. */
  items: JobItemCounts | null;
  /** Null when the job cannot be retried: the one statement of it here. */
  retryConsequence: JobRetryConsequence | null;
}

/** One item of a job, and whether a root admin may run it again (#4495). */
export interface ActivityJobItem {
  item: JobItem;
  canRetry: boolean;
}

/** The one read of background jobs for the Activity grid; every filtered view goes through it. */
export class ActivityService {
  constructor(private readonly deps: {
    jobs: Pick<BackgroundJobRepository, 'findActivity' | 'findAttentionActivity' | 'findItemWaits' | 'findOpenFailedOfTypes' | 'countOpenFailedOfTypesByScope' | 'closeFailed' | 'findJob' | 'countItemsByStatus' | 'findItems'>;
    /** What each job type is (#4422): its kind, and what its failure for good means. */
    backgroundJobTypeDefinitions: BackgroundJobTypeDefinitionReader;
    syncRuns: Pick<ProviderSyncRunRepository, 'findByBackgroundJobIds'>;
    sportEvents: Pick<SportEventRepository, 'findNames' | 'findRowsByIds' | 'findIdsOfSportLeague'>;
    sportLeagues: Pick<SportLeagueRepository, 'findNames'>;
    /** How long a finished job is kept: how far back the ALL_KEPT window goes. */
    finishedJobsKeptDays: number;
    /** How long the shorter windows are. */
    windowLengths: { pastDayHours: number; pastWeekDays: number };
    now: Clock;
  }) {}

  /** Every job in the window and scope: Activity's "Every job" view. */
  async list(filters: ActivityFilters): Promise<ActivityListing> {
    const window = windowOf(filters);
    return { window, jobs: await this.present(await this.deps.jobs.findActivity(await this.scope(filters, window))) };
  }

  /**
   * The jobs a root admin acts on (#3297), Activity's default view: those `activityAttention`
   * names (failed, syncs, started by a person) in the same window and scope.
   */
  async listAttention(filters: ActivityFilters): Promise<ActivityListing> {
    const window = windowOf(filters);
    const attention = activityAttention(this.deps.backgroundJobTypeDefinitions.allDefinitions());
    return { window, jobs: await this.present(await this.deps.jobs.findAttentionActivity(await this.scope(filters, window), attention)) };
  }

  /**
   * The jobs that failed for good, or finished with failed items (#4495), and need a root admin
   * (#3309), most recently ended first: of a
   * type whose final failure is NEEDS_ADMIN (`BackgroundJobTypeDefinition.finalFailure`), and still open, so
   * not since run again, done by a newer job of their subject, or closed. Findings shows them.
   */
  async listOpenFailures(): Promise<ActivityJob[]> {
    return this.present(await this.deps.jobs.findOpenFailedOfTypes(this.typesNeedingAdmin()));
  }

  /**
   * How many open jobs that failed or finished with failed items need a root admin (#3309), per sport league (a job on an event takes
   * its event's league) and with none for a job about no league: the Findings count, read without
   * the jobs themselves. Two reads for the jobs, and one for their events' leagues when any names an
   * event alone.
   */
  async countOpenFailuresByLeague(): Promise<Array<{ sportLeagueId: string | null; count: number }>> {
    const scopes = await this.deps.jobs.countOpenFailedOfTypesByScope(this.typesNeedingAdmin());
    const eventIds = unique(scopes.filter((scope) => scope.sportLeagueId === null).map((scope) => scope.sportEventId ?? undefined));
    const events = eventIds.length === 0 ? [] : await this.deps.sportEvents.findRowsByIds(eventIds);
    const leagueOfEvent = new Map(events.map((event) => [event.id, event.sportLeagueId]));
    const byLeague = new Map<string | null, number>();
    for (const scope of scopes) {
      const leagueId = scope.sportLeagueId ?? (scope.sportEventId === null ? null : leagueOfEvent.get(scope.sportEventId) ?? null);
      byLeague.set(leagueId, (byLeague.get(leagueId) ?? 0) + scope.count);
    }
    return [...byLeague].map(([sportLeagueId, count]) => ({ sportLeagueId, count }));
  }

  /** The job types whose failure for good needs a root admin (#3309): the one rule the list and its count share. */
  private typesNeedingAdmin(): BackgroundJobType[] {
    return backgroundJobTypesNeedingAdmin(this.deps.backgroundJobTypeDefinitions.allDefinitions());
  }

  /**
   * A root admin's close of a job that FAILED, or finished with item errors (#4495), without running
   * it again (#3309), through the job status owner's CLOSE_FAILED_JOB move, recording who and when:
   * answered as its Activity row. Refuses any other job (409), or one that does not exist (404).
   */
  async close(jobId: string, closedByUserId: string): Promise<ActivityJob> {
    const closed: BackgroundJobClose = await this.deps.jobs.closeFailed(jobId, { closedByUserId, now: this.deps.now() });
    if (closed.outcome === 'NOT_FOUND') throw new CodedError('ACTIVITY_JOB_NOT_FOUND', `Background job ${jobId} does not exist.`);
    if (closed.outcome === 'NOT_FAILED') throw new CodedError('ACTIVITY_JOB_NOT_FAILED', `Background job ${jobId} did not fail or finish with failed items, so it is not closed.`);
    return onlyOne(await this.present([closed.job]), 'presented job');
  }

  /**
   * The read's window, as times up to now, and its scope. A league's scope takes its events' ids,
   * asked of the events' owner in one read.
   */
  private async scope(filters: ActivityFilters, window: ActivityWindow): Promise<BackgroundJobActivityFilter> {
    const createdTo = this.deps.now();
    const createdFrom = new Date(createdTo.getTime() - this.windowMs(window));
    const { sportLeagueId, sportEventId } = filters;
    const sportLeague = sportLeagueId === undefined ? undefined : { id: sportLeagueId, sportEventIds: await this.deps.sportEvents.findIdsOfSportLeague(sportLeagueId) };
    return { sportLeague, sportEventId, createdFrom, createdTo };
  }

  /** How long a window is. */
  private windowMs(window: ActivityWindow): number {
    const { finishedJobsKeptDays, windowLengths } = this.deps;
    switch (window) {
      case ActivityWindow.PAST_DAY: return windowLengths.pastDayHours * HOUR_MS;
      case ActivityWindow.PAST_WEEK: return windowLengths.pastWeekDays * DAY_MS;
      case ActivityWindow.ALL_KEPT: return finishedJobsKeptDays * DAY_MS;
    }
  }

  /**
   * One job by its id (#4495), for a root admin who opened it: its row, how its items stand, from one
   * grouped count made only for a job that lists items, and what a retry would do. 404 for none.
   */
  async get(jobId: string): Promise<ActivityJobDetail> {
    const job = await this.jobOf(jobId);
    const [row, items] = await Promise.all([
      this.present([job]).then((rows) => onlyOne(rows, 'presented job')),
      job.itemCount === undefined ? null : this.deps.jobs.countItemsByStatus(jobId),
    ]);
    return { row, items, retryConsequence: row.canRetry ? jobRetryConsequence(items?.[JobItemStatus.FAILED] ?? 0, items) : null };
  }

  /** One job's items with work left (#4495): failed, running and waiting. 404 for no such job; none for a job that lists none. */
  async listItemsNotDone(jobId: string): Promise<ActivityJobItem[]> {
    return this.itemsIn(jobId, JOB_ITEM_NOT_DONE_STATUSES);
  }

  /** One job's items that did their work (#4495), asked for apart: there may be hundreds. 404 for no such job. */
  async listItemsDone(jobId: string): Promise<ActivityJobItem[]> {
    return this.itemsIn(jobId, [JobItemStatus.SUCCEEDED]);
  }

  private async itemsIn(jobId: string, statuses: readonly JobItemStatus[]): Promise<ActivityJobItem[]> {
    const job = await this.jobOf(jobId);
    const items = await this.deps.jobs.findItems(jobId, statuses);
    return items.map((item) => ({ item, canRetry: item.status === JobItemStatus.FAILED && canRetryBackgroundJob(job) }));
  }

  private async jobOf(jobId: string): Promise<BackgroundJob> {
    const job = await this.deps.jobs.findJob(jobId);
    if (job === null) throw new CodedError('ACTIVITY_JOB_NOT_FOUND', `Background job ${jobId} does not exist.`);
    return job;
  }

  /**
   * A root admin's retry of a job (#2432, #4495), which its route made: its failed items are due
   * again on the same job, or the whole job is, with its own payload and its tries reset (#3152).
   * Answers its Activity row and what the retry did, by the rule `get` offers it with. Refuses a job
   * with nothing to run again (409) or that does not exist (404).
   */
  async retried(jobId: string, requeue: JobRetry): Promise<{ row: ActivityJob; consequence: JobRetryConsequence }> {
    if (requeue.outcome === 'NOT_FOUND') throw new CodedError('ACTIVITY_JOB_NOT_FOUND', `Background job ${jobId} does not exist.`);
    if (requeue.outcome === 'NOT_FAILED') throw new CodedError('ACTIVITY_JOB_NOT_FAILED', `Background job ${jobId} did not fail or finish with failed items, so it is not run again.`);
    return this.retriedAnswer(requeue.job, 'itemsToRun' in requeue ? requeue.itemsToRun : 0);
  }

  /** As `retried`, for one failed item (#4495). Refuses an item not failed, or whose job runs or is closed (409), or that the job does not have (404). */
  async retriedItem(itemId: string, requeue: JobItemRequeue): Promise<{ row: ActivityJob; consequence: JobRetryConsequence }> {
    if (requeue.outcome === 'NOT_FOUND') throw new CodedError('ACTIVITY_JOB_ITEM_NOT_FOUND', `The job has no item ${itemId}.`);
    if (requeue.outcome === 'NOT_FAILED') throw new CodedError('ACTIVITY_JOB_ITEM_NOT_FAILED', `Job item ${itemId} is not a failed item of a finished job, so it is not run again.`);
    return this.retriedAnswer(requeue.job, requeue.itemsToRun);
  }

  private async retriedAnswer(job: BackgroundJob, itemsToRun: number): Promise<{ row: ActivityJob; consequence: JobRetryConsequence }> {
    const row = onlyOne(await this.present([job]), 'presented job');
    return { row, consequence: jobRetryConsequence(itemsToRun, itemsToRun === 0 ? null : await this.deps.jobs.countItemsByStatus(job.id)) };
  }

  /**
   * Jobs as the grid shows them: each with its sync runs and the names of the sport league and
   * event it is about, in a fixed four reads however many jobs there are. Also how a route that
   * queues a job answers it, so it reads the same as its Activity row.
   */
  async present(jobs: readonly BackgroundJob[]): Promise<ActivityJob[]> {
    const eventIds = unique(jobs.map((job) => job.sportEventId));
    const [runs, waits, events] = await Promise.all([
      this.deps.syncRuns.findByBackgroundJobIds(jobs.map((job) => job.id)),
      this.deps.jobs.findItemWaits(jobs.filter((job) => job.status === BackgroundJobStatus.RUNNING).map((job) => job.id), this.deps.now()),
      eventIds.length === 0 ? [] : this.deps.sportEvents.findNames(eventIds),
    ]);
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const leagueIds = unique([...jobs.map((job) => job.sportLeagueId), ...events.map((event) => event.sportLeagueId)]);
    const leagueNames = leagueIds.length === 0 ? new Map<string, string>() : await this.deps.sportLeagues.findNames(leagueIds);

    const runIdsByJob = new Map<string, string[]>();
    for (const run of runs) {
      if (run.backgroundJobId === null) continue;
      const ids = runIdsByJob.get(run.backgroundJobId) ?? [];
      ids.push(run.id);
      runIdsByJob.set(run.backgroundJobId, ids);
    }
    return jobs.map((job) => {
      const event = job.sportEventId === undefined ? undefined : eventsById.get(job.sportEventId);
      const leagueId = job.sportLeagueId ?? event?.sportLeagueId;
      const leagueName = leagueId === undefined ? undefined : leagueNames.get(leagueId);
      return {
        job,
        kind: this.deps.backgroundJobTypeDefinitions.definitionOf(job.type).kind,
        syncRunIds: runIdsByJob.get(job.id) ?? [],
        sportLeague: leagueId === undefined || leagueName === undefined ? null : { id: leagueId, name: leagueName },
        sportEvent: event ? { id: event.id, name: event.name, weekName: event.weekName } : null,
        waitingUntil: waits.get(job.id) ?? null,
        canRetry: canRetryBackgroundJob(job),
        canClose: canCloseBackgroundJob(job.status),
      };
    });
  }
}

/** The ids given, each once, leaving out the missing ones. */
function unique(ids: ReadonlyArray<string | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

/** The window a read answers: the one asked for, else every job kept for one league or event, and the past day for the whole platform. */
function windowOf({ window, sportLeagueId, sportEventId }: ActivityFilters): ActivityWindow {
  return window ?? (sportLeagueId === undefined && sportEventId === undefined ? ActivityWindow.PAST_DAY : ActivityWindow.ALL_KEPT);
}

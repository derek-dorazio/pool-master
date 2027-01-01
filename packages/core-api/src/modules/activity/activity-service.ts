/**
 * Activity (#1819): one read over every background job, for the root admin's Activity grid and
 * the same grid filtered to a sport league or an event. Nothing pages it: the grid holds
 * thousands of rows, and the filters narrow it. A queue-time window bounds every read: 24 hours
 * when it is not narrowed to a league or an event, and every job kept (30 days) when it is.
 *
 * A read is four queries however many jobs it answers (five with a league: its events' ids
 * first): the jobs; then the sync runs those jobs ran, so a sync row opens its run's detail,
 * beside the events the jobs are about; then the sport leagues, the jobs' own and their events'.
 */

import type { Clock } from '../../core/clock';
import type {
  BackgroundJobClose,
  BackgroundJobRepository,
  BackgroundJobRequeue,
  BackgroundJobTypeDefinitionReader,
  ProviderSyncRunRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import {
  activityAttention,
  backgroundJobTypesNeedingAdmin,
  canCloseBackgroundJob,
  canRetryBackgroundJob,
  type BackgroundJob,
  type BackgroundJobActivityFilter,
  type BackgroundJobKind,
  type BackgroundJobType,
  type EventNameFields,
  onlyOne,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';

const HOUR_MS = 60 * 60_000;
/** The unnarrowed grid's window: the last day. */
export const ACTIVITY_DEFAULT_WINDOW_HOURS = 24;

/** A window that ends before it starts: it could only ever answer nothing, so it is refused. */
export class ActivityWindowError extends Error {
  readonly statusCode = 400;
  readonly code: ApiErrorCode = 'ACTIVITY_WINDOW_INVALID';

  constructor() {
    super('The Activity window\'s `from` is after its `to`.');
    this.name = 'ActivityWindowError';
  }
}

/** A retry of a job that does not exist (#2432). */
class ActivityJobNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code: ApiErrorCode = 'ACTIVITY_JOB_NOT_FOUND';

  constructor(jobId: string) {
    super(`Background job ${jobId} does not exist.`);
    this.name = 'ActivityJobNotFoundError';
  }
}

/**
 * A retry or a close of a job that is not FAILED: it is waiting, running, done or closed, so it is
 * not run again (#2432) or closed (#3309).
 */
class ActivityJobNotFailedError extends Error {
  readonly statusCode = 409;
  readonly code: ApiErrorCode = 'ACTIVITY_JOB_NOT_FAILED';

  constructor(jobId: string, refused: 'run again' | 'closed') {
    super(`Background job ${jobId} is not FAILED, so it is not ${refused}.`);
    this.name = 'ActivityJobNotFailedError';
  }
}

export interface ActivityFilters {
  sportLeagueId?: string;
  sportEventId?: string;
  from?: Date;
  to?: Date;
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
  /** Whether a root admin may run it again (#2432): `canRetryBackgroundJob`. */
  canRetry: boolean;
  /** Whether a root admin may close it without running it again (#3309): `canCloseBackgroundJob`. */
  canClose: boolean;
}

/** The one read of background jobs for the Activity grid; every filtered view goes through it. */
export class ActivityService {
  constructor(private readonly deps: {
    jobs: Pick<BackgroundJobRepository, 'findActivity' | 'findAttentionActivity' | 'findOpenFailedOfTypes' | 'countOpenFailedOfTypesByScope' | 'closeFailed'>;
    /** What each job type is (#4422): its kind, and what its failure for good means. */
    backgroundJobTypeDefinitions: BackgroundJobTypeDefinitionReader;
    syncRuns: Pick<ProviderSyncRunRepository, 'findByBackgroundJobIds'>;
    sportEvents: Pick<SportEventRepository, 'findNames' | 'findRowsByIds' | 'findIdsOfSportLeague'>;
    sportLeagues: Pick<SportLeagueRepository, 'findNames'>;
    /** How long a finished job is kept: a read narrowed to a league or an event goes back this far. */
    finishedJobsKeptDays: number;
    now: Clock;
  }) {}

  /** Every job in the window and scope: Activity's "Every job" view. */
  async list(filters: ActivityFilters): Promise<ActivityJob[]> {
    return this.present(await this.deps.jobs.findActivity(await this.scope(filters)));
  }

  /**
   * The jobs a root admin acts on (#3297), Activity's default view: those `activityAttention`
   * names (failed, syncs, started by a person) in the same window and scope.
   */
  async listAttention(filters: ActivityFilters): Promise<ActivityJob[]> {
    return this.present(await this.deps.jobs.findAttentionActivity(await this.scope(filters), activityAttention(this.deps.backgroundJobTypeDefinitions.allDefinitions())));
  }

  /**
   * The jobs that failed for good and need a root admin (#3309), most recently failed first: of a
   * type whose final failure is NEEDS_ADMIN (`BackgroundJobTypeDefinition.finalFailure`), and still open, so
   * not since run again, done by a newer job of their subject, or closed. Findings shows them.
   */
  async listOpenFailures(): Promise<ActivityJob[]> {
    return this.present(await this.deps.jobs.findOpenFailedOfTypes(this.typesNeedingAdmin()));
  }

  /**
   * How many open failed jobs need a root admin (#3309), per sport league (a job on an event takes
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
   * A root admin's close of a FAILED job without running it again (#3309), through the job status
   * owner's CLOSE_FAILED_JOB move, recording who and when: answered as its Activity row. Refuses a
   * job that is not FAILED (409) or does not exist (404).
   */
  async close(jobId: string, closedByUserId: string): Promise<ActivityJob> {
    const closed: BackgroundJobClose = await this.deps.jobs.closeFailed(jobId, { closedByUserId, now: this.deps.now() });
    if (closed.outcome === 'NOT_FOUND') throw new ActivityJobNotFoundError(jobId);
    if (closed.outcome === 'NOT_FAILED') throw new ActivityJobNotFailedError(jobId, 'closed');
    return onlyOne(await this.present([closed.job]), 'presented job');
  }

  /**
   * The read's window and scope: 24 hours unnarrowed, every job kept for a league or an event;
   * refused when it ends before it starts. A league's scope takes its events' ids, asked of the
   * events' owner in one read.
   */
  private async scope(filters: ActivityFilters): Promise<BackgroundJobActivityFilter> {
    const createdTo = filters.to ?? this.deps.now();
    const narrowed = filters.sportLeagueId !== undefined || filters.sportEventId !== undefined;
    const windowHours = narrowed ? this.deps.finishedJobsKeptDays * 24 : ACTIVITY_DEFAULT_WINDOW_HOURS;
    const createdFrom = filters.from ?? new Date(createdTo.getTime() - windowHours * HOUR_MS);
    if (createdFrom > createdTo) throw new ActivityWindowError();
    const { sportLeagueId, sportEventId } = filters;
    const sportLeague = sportLeagueId === undefined ? undefined : { id: sportLeagueId, sportEventIds: await this.deps.sportEvents.findIdsOfSportLeague(sportLeagueId) };
    return { sportLeague, sportEventId, createdFrom, createdTo };
  }

  /**
   * A root admin's retry of a FAILED job (#2432), which its route queued again with its own
   * payload, due now, its tries reset (#3152): answered as its Activity row. Refuses a job that was
   * not FAILED (409) or does not exist (404).
   */
  async retried(jobId: string, requeue: BackgroundJobRequeue): Promise<ActivityJob> {
    if (requeue.outcome === 'NOT_FOUND') throw new ActivityJobNotFoundError(jobId);
    if (requeue.outcome === 'NOT_FAILED') throw new ActivityJobNotFailedError(jobId, 'run again');
    return onlyOne(await this.present([requeue.job]), 'presented job');
  }

  /**
   * Jobs as the grid shows them: each with its sync runs and the names of the sport league and
   * event it is about, in a fixed three reads however many jobs there are. Also how a route that
   * queues a job answers it, so it reads the same as its Activity row.
   */
  async present(jobs: readonly BackgroundJob[]): Promise<ActivityJob[]> {
    const eventIds = unique(jobs.map((job) => job.sportEventId));
    const [runs, events] = await Promise.all([
      this.deps.syncRuns.findByBackgroundJobIds(jobs.map((job) => job.id)),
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
        canRetry: canRetryBackgroundJob(job.status),
        canClose: canCloseBackgroundJob(job.status),
      };
    });
  }
}

/** The ids given, each once, leaving out the missing ones. */
function unique(ids: ReadonlyArray<string | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

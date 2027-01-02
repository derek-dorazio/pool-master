/**
 * Queues background jobs (#1439). A job's payload is checked against its type's schema here, so a
 * bad payload fails where it was made, not minutes later on another task.
 *
 * A job whose cause is written elsewhere is queued in that write's transaction: the caller builds
 * the job with `request`, hands it to the adapter writing the cause, and calls `queued` once the
 * transaction has committed. Jobs with no other write go through `enqueueAll`.
 */

import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, BackgroundJobRequeue, JobItemRequeue, JobItemsRequeue } from '@poolmaster/shared/db';
import { JobStartedAs, type BackgroundJob, type BackgroundJobRequest, type BackgroundJobType, type JobScheduleDefinition, type JobStart } from '@poolmaster/shared/domain';
import { BACKGROUND_JOB_PAYLOADS, BACKGROUND_JOB_SCOPES, backgroundJobSubjectOf, type BackgroundJobPayload } from './background-job-payloads';

/**
 * The jobs a write carries into its own transaction, and what to call once that write has
 * committed (the runner's wake). A write that fails or is not made leaves `queued` uncalled.
 */
export interface JobsForWrite {
  jobs: readonly BackgroundJobRequest[];
  queued(): void;
}

/** No jobs, and nothing to wake: what a write carries when nothing it changes needs one. */
export const NO_JOBS_FOR_WRITE: JobsForWrite = { jobs: [], queued: () => undefined };

/** Several writes' jobs carried by one write: all of them, and each one's wake once it commits. */
export function combineJobsForWrite(...writes: readonly JobsForWrite[]): JobsForWrite {
  return {
    jobs: writes.flatMap((write) => write.jobs),
    queued: () => { for (const write of writes) write.queued(); },
  };
}

export interface BackgroundJobOptions {
  /** Due at once when omitted. */
  runAt?: Date;
  /**
   * One job waiting for its first try per subject: a key such a job holds queues nothing, so a
   * request made twice (a double submit, a retried write, two sweeps) runs once. Every request
   * names its key (#3015). `null` says each request runs as a job of its own, for the rare job
   * whose payload differs per request and whose second run does no harm; the call says why.
   */
  dedupeKey: string | null;
}

/** A schedule's door was asked for a job type its definition does not list (#4529): add the type to `JobScheduleDefinition.queues`, or queue it through another door. */
class JobNotOfScheduleError extends Error {
  constructor(type: BackgroundJobType, schedule: JobScheduleDefinition) {
    super(`The ${schedule.code} schedule does not queue ${type} jobs: its definition lists ${schedule.queues.join(', ')}`);
    this.name = 'JobNotOfScheduleError';
  }
}

/** Why a job not queued by a schedule's run was queued: what a door that is no schedule's states. */
export type JobStartedOffSchedule = Exclude<JobStartedAs, typeof JobStartedAs.SCHEDULE_RUN>;

export class InvalidBackgroundJobPayloadError extends Error {
  constructor(type: BackgroundJobType, detail: string) {
    super(`Invalid ${type} job payload: ${detail}`);
    this.name = 'InvalidBackgroundJobPayloadError';
  }
}

/**
 * Builds job requests and writes nothing (#3152): what a job builder, a domain event handler and
 * a job's handler hold. The request is written by whoever is handed it: the adapter writing its
 * cause, or the job runner for a job's own answer (`QueuesJobs`).
 */
export interface JobRequests {
  /** A job checked against its type's schema. */
  request<T extends BackgroundJobType>(type: T, payload: BackgroundJobPayload<T>, options: BackgroundJobOptions): BackgroundJobRequest;
}

/**
 * Wakes the runner once a write that carried jobs into its own transaction has committed (#3152):
 * held with `JobRequests` by what writes its jobs with its cause (the domain events, an import that
 * writes its rows and their jobs together). It writes nothing.
 */
export interface JobWake {
  /** A job the caller wrote in its own transaction has committed: run it now. */
  queued(): void;
}

/**
 * Writes job requests (#3152): held only by what starts work with no write behind it, which is a
 * sweep, an admin or webhook route that starts work on request, and the job runner. A service
 * raises a domain event instead, and a job answers `QueuesJobs`.
 */
export interface JobStarter {
  /** Queues one job built with `request`, wakes the runner, and answers the job. */
  enqueueRequestReturning(request: BackgroundJobRequest): Promise<BackgroundJob>;
  /** Queues jobs built with `request` in one write and wakes the runner; resolves to how many were written. */
  enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number>;
  /**
   * A root admin's retry of a job (#2432, #4495): its failed items run again on the same job, or,
   * for a FAILED job with none, the job itself. Due now, and the runner woken.
   */
  requeueFailed(jobId: string): Promise<JobRetry>;
  /** A root admin's retry of one failed item of a finished job (#4495), on that job. */
  requeueFailedItem(item: { jobId: string; itemId: string }): Promise<JobItemRequeue>;
}

/** What a retry of a job did: its failed items are due again, or the whole job is, or it was refused. */
export type JobRetry = Extract<JobItemsRequeue, { outcome: 'REQUEUED' }> | BackgroundJobRequeue;

/**
 * What a door states, in its type (#4529): a holder's dependency names the one it takes, so the
 * composition root cannot hand a sweep, a "do it now" service or the domain event handler map a
 * door that states anything else. It does not compile.
 */
export interface JobDoor<StartedAs extends JobStartedAs> {
  /** Why every job this door queues was queued. */
  readonly startedAs: StartedAs;
}

/** A schedule's own door: what the sync tick, a timed sweep and the jobs of its chain queue through. */
export type ScheduleRunJobs = JobRequests & Pick<JobStarter, 'enqueueAll'> & JobDoor<typeof JobStartedAs.SCHEDULE_RUN>;

/** The door of a person's own request for the work: what a "do it now" service builds its job through. */
export type OwnRequestJobs = JobRequests & JobDoor<typeof JobStartedAs.OWN_REQUEST>;

/**
 * The one way to queue a background job; checks the payload against its type's schema first.
 *
 * A queue is one door (#4529): every request it builds is stamped with why it was queued, the
 * `startedAs` the queue was made with. There is no queue without one, so no request has a default,
 * and a request takes nothing from the job under way. The composition root makes the app's doors
 * from one queue (`as`) and hands each holder the door that is true of the jobs it queues: the
 * domain event handler map and a write whose result needs a job get the follow-up door, a timed
 * sweep and the jobs of its chain the schedule's, and a route that runs work because a person
 * asked for that work (Sync now) the person's own. A holder that queues two kinds holds two doors.
 *
 * A schedule's door (`forSchedule`) is the only one that states a run of a schedule, and it builds
 * requests only of the job types that schedule's definition lists: any other throws
 * (`JobNotOfScheduleError`). So the list is what the schedule queues, and a job type's definition
 * can name as its schedule only one that lists it.
 */
export class BackgroundJobQueue<StartedAs extends JobStartedAs = JobStartedAs> implements JobRequests, JobStarter, JobWake, JobDoor<StartedAs> {
  /** Shared by every door made from one queue, so the runner set on any of them is woken by all. */
  private readonly wakeTarget: { runner?: { wake(): void } };

  constructor(private readonly options: {
    jobs: Pick<BackgroundJobRepository, 'enqueueAll' | 'enqueueReturning' | 'requeueFailed' | 'requeueFailedItems' | 'requeueFailedItem'>;
    /** What started the work in progress: the entry point's scope (#1861, #3152). */
    currentStart: () => JobStart;
    now: Clock;
    /** Why every job this door queues was queued (#4529), for a door that is no schedule's. */
    startedAs: StartedAs & JobStartedOffSchedule;
  }, wakeTarget: { runner?: { wake(): void } } = {}, private readonly schedule: JobScheduleDefinition | null = null) {
    this.wakeTarget = wakeTarget;
    // A schedule's door is built only by `forSchedule`, whose return type says SCHEDULE_RUN.
    this.startedAs = (schedule === null ? options.startedAs : JobStartedAs.SCHEDULE_RUN) as StartedAs;
  }

  /** What this door states of every request it builds: why the job was queued (#4529). */
  readonly startedAs: StartedAs;

  /** Another door onto the same queue: its requests are stamped `startedAs`, and it wakes the same runner. */
  as<Other extends JobStartedOffSchedule>(startedAs: Other): BackgroundJobQueue<Other> {
    return new BackgroundJobQueue<Other>({ ...this.options, startedAs }, this.wakeTarget);
  }

  /**
   * A schedule's door onto the same queue, for the sync tick or a timed sweep and the jobs of its
   * chain: its requests are stamped a run of the schedule, and it builds only the job types the
   * schedule's definition lists.
   */
  forSchedule(schedule: JobScheduleDefinition): BackgroundJobQueue<typeof JobStartedAs.SCHEDULE_RUN> {
    return new BackgroundJobQueue<typeof JobStartedAs.SCHEDULE_RUN>(this.options as never, this.wakeTarget, schedule);
  }

  /**
   * The runner a queued job wakes, so a job on an idle system starts at once on the task that
   * queued it rather than at the next poll. Set once, when the app is built.
   */
  wakes(runner: { wake(): void }): void {
    this.wakeTarget.runner = runner;
  }

  /** A job checked against its type's schema, for an adapter to write in the caller's transaction. */
  request<T extends BackgroundJobType>(
    type: T,
    payload: BackgroundJobPayload<T>,
    options: BackgroundJobOptions,
  ): BackgroundJobRequest {
    if (this.schedule !== null && !this.schedule.queues.includes(type)) throw new JobNotOfScheduleError(type, this.schedule);
    const parsed = BACKGROUND_JOB_PAYLOADS[type].safeParse(payload);
    if (!parsed.success) throw new InvalidBackgroundJobPayloadError(type, parsed.error.message);
    // The registries are exhaustive over the type, so the scope for `type` reads this payload.
    const scopeOf = BACKGROUND_JOB_SCOPES[type] as (payload: unknown) => ReturnType<(typeof BACKGROUND_JOB_SCOPES)[T]>;
    const scope = scopeOf(parsed.data);
    // What its work is about (#3309), from the payload through its type's definition; none for a
    // type whose failure nothing or its next run replaces.
    const subject = backgroundJobSubjectOf(type, parsed.data);
    return {
      type,
      payload: parsed.data,
      runAt: options.runAt,
      ...(options.dedupeKey !== null && { dedupeKey: options.dedupeKey }),
      // What started it (#1861, #3152) is the entry point's scope, never the caller's say: the
      // request, webhook delivery, sweep or job handler under way (`JobStarts.current`), which
      // throws when there is none.
      start: this.options.currentStart(),
      // Why it was queued (#4529) is this door's, stated when the door was made.
      startedAs: this.startedAs,
      ...scope,
      ...(subject !== undefined && { subject }),
    };
  }

  /**
   * Queues one job built with `request`, wakes the runner, and answers the job (#1819): the one
   * written, or the job waiting for its first try that already holds its dedupe key.
   */
  async enqueueRequestReturning(request: BackgroundJobRequest): Promise<BackgroundJob> {
    const job = await this.options.jobs.enqueueReturning(request);
    this.queued();
    return job;
  }

  /** Queues jobs built with `request` in one write and wakes the runner; resolves to how many were written. */
  async enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number> {
    if (requests.length === 0) return 0;
    const written = await this.options.jobs.enqueueAll(requests);
    this.queued();
    return written;
  }

  /**
   * A root admin's retry of a job (#2432, #4495): its failed items when it has any, otherwise the
   * job itself. Due now, and the runner woken so it runs at once rather than at the next poll.
   * Wakes nothing when nothing was requeued. The caller's unit of work holds the writes.
   */
  async requeueFailed(jobId: string): Promise<JobRetry> {
    const now = this.options.now();
    const items = await this.options.jobs.requeueFailedItems(jobId, now);
    const requeue = items.outcome === 'REQUEUED' ? items : await this.options.jobs.requeueFailed(jobId, now);
    if (requeue.outcome === 'REQUEUED') this.queued();
    return requeue;
  }

  /** A root admin's retry of one failed item (#4495), as `requeueFailed` wakes the runner. */
  async requeueFailedItem(item: { jobId: string; itemId: string }): Promise<JobItemRequeue> {
    const requeue = await this.options.jobs.requeueFailedItem(item, this.options.now());
    if (requeue.outcome === 'REQUEUED') this.queued();
    return requeue;
  }

  /** A job the caller wrote in its own transaction has committed: run it now. */
  queued(): void {
    this.wakeTarget.runner?.wake();
  }
}

import type { BackgroundJobType, JobSchedule } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load (`static-data/README.md`).
import type { JOB_SCHEDULE_DEFINITIONS } from './static-data/job-schedule-definition';

/**
 * What a job schedule is (#4529): one object per `JobSchedule`, the sync tick, each timed sweep and
 * the final box score wait. A schedule is what asks again for the same work for as long as it is
 * still wanted, so a failed job it queued waits for its next run
 * (`rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). It says which job types the schedule queues on its runs, its chain's jobs
 * included (a sweep's next page, its per-league jobs). The job queue's door for a schedule builds
 * requests of these types only and refuses any other, so the list is what the schedule really
 * queues, and a job type can name among its schedules only one that lists it
 * (`BackgroundJobTypeDefinition.schedules`, checked by the compiler).
 */
export interface JobScheduleDefinition {
  /** Which schedule this is. */
  readonly code: JobSchedule;
  /** What the schedule does on each run, in English, for agents and root admins. Not a display string. */
  readonly description: string;
  /** The job types it queues, by its own run or by a job of its chain. */
  readonly queues: readonly BackgroundJobType[];
}

/** The schedules whose definition lists a job type, read from the list's type: what that type may name as its schedule. */
export type JobScheduleQueueing<Type extends BackgroundJobType> = {
  [Schedule in JobSchedule]: Type extends (typeof JOB_SCHEDULE_DEFINITIONS)[Schedule]['queues'][number] ? Schedule : never
}[JobSchedule];

import type { JobSchedule, JobStartedAs } from '@poolmaster/shared/domain';
import { jobScheduleDefinitions } from '../../packages/core-api/src/composition/definitions';
import type { BackgroundJobQueue } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';

/**
 * A schedule's own door onto a test's job queue, as the app hands each sweep its own (#4529): its
 * requests are a run of that schedule, and it refuses a job type the schedule's definition does
 * not list, so a sweep's test fails when the sweep queues a type its schedule does not declare.
 */
export function scheduleDoorOf(queue: BackgroundJobQueue, schedule: JobSchedule): BackgroundJobQueue<typeof JobStartedAs.SCHEDULE_RUN> {
  return queue.forSchedule(jobScheduleDefinitions.definitionOf(schedule));
}

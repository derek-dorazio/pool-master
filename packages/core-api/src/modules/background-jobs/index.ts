/**
 * The background jobs module's public surface: the queue, the runner, job payloads and retention.
 */

export {
  BackgroundJobQueue,
  InvalidBackgroundJobPayloadError,
  NO_JOBS_FOR_WRITE,
  combineJobsForWrite,
  type BackgroundJobOptions,
  type JobRequests,
  type JobStarter,
  type JobsForWrite,
} from './background-job-queue';
export {
  BACKGROUND_JOB_CONCURRENCY,
  BACKGROUND_JOB_LEASE_MS,
  BACKGROUND_JOB_MAX_ATTEMPTS,
  BACKGROUND_JOB_POLL_MS,
  BACKGROUND_JOB_RETRY_DELAYS_MS,
  BackgroundJobRunner,
  DISCARD_BACKGROUND_JOB,
  PermanentBackgroundJobError,
  QueuesJobs,
  RunAgainLater,
  readBackgroundJobMaxTasks,
  readBackgroundJobPollMs,
  type BackgroundJobAnswer,
  type BackgroundJobEnd,
  type BackgroundJobContext,
  type BackgroundJobHandlers,
} from './background-job-runner';
export { BackgroundJobRetention, FINISHED_BACKGROUND_JOBS_KEPT_DAYS } from './background-job-retention';
export { BACKGROUND_JOB_PAYLOADS, BACKGROUND_JOB_SCOPES, type BackgroundJobPayload } from './background-job-payloads';

import type { SystemTuning } from '../core/config';
import type { BackgroundJobRunnerTuning } from '../modules/background-jobs';

/** The job runner's part of the system config: every failed job is run again as `rerun` says, and found on the `queue` check. */
export function backgroundJobRunnerTuning({ rerun, checkEvery, timeout, jobs }: SystemTuning): BackgroundJobRunnerTuning {
  return {
    retryDelaysMs: rerun.queuedWorkMs,
    pollMs: checkEvery.queueMs,
    leaseMs: timeout.leaseMs,
    concurrency: jobs.concurrency,
    itemConcurrency: jobs.itemConcurrency,
    shutdownGraceMs: jobs.shutdownGraceMs,
  };
}

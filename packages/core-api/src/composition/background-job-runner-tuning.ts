import type { SystemTuning } from '../core/config';
import type { BackgroundJobRunnerTuning } from '../modules/background-jobs';

/** The job runner's part of the system config: every job is tried again on the `tryHard` profile and found on the `queue` check. */
export function backgroundJobRunnerTuning({ retry, checkEvery, timeout, jobs }: SystemTuning): BackgroundJobRunnerTuning {
  return {
    retryDelaysMs: retry.tryHard.delaysMs,
    pollMs: checkEvery.queueMs,
    leaseMs: timeout.leaseMs,
    concurrency: jobs.concurrency,
    shutdownGraceMs: jobs.shutdownGraceMs,
  };
}

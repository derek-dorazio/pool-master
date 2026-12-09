/**
 * The SWEEPSTAKES_DRAW_RECEIPTS job's handler (#2853), apart from its payload so the job registry's
 * schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { SweepstakesDrawReceiptsJobPayload } from './draw-receipts-job';
import type { DrawReceipts } from './draw-receipts';

/**
 * The job's handler, sending one draw's receipts. Anything that throws, the draw's read as much as
 * its send, fails the job for good, with no runner retry: the sweep is the retry, queueing a fresh
 * job every five minutes while the draw still owes its receipts, so a draw that keeps failing
 * leaves one FAILED row each sweep rather than a growing chain of retries.
 */
export function sweepstakesDrawReceiptsJobHandler(receipts: Pick<DrawReceipts, 'sendForContest'>) {
  return async ({ contestId }: SweepstakesDrawReceiptsJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await receipts.sendForContest(contestId);
    } catch (error) {
      throw new PermanentBackgroundJobError('The sweepstakes draw\'s receipts failed', { cause: error });
    }
  };
}

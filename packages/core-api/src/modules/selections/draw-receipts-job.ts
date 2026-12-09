/**
 * The job that sends one Sweepstakes draw's receipts (#2853): its payload and the request the
 * receipts sweep queues. Its handler, `sweepstakesDrawReceiptsJobHandler`, runs
 * `DrawReceipts.sendForContest`, which reads the draw's mark again when the job runs, so a draw
 * whose receipts another try already sent queues nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const SweepstakesDrawReceiptsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type SweepstakesDrawReceiptsJobPayload = z.infer<typeof SweepstakesDrawReceiptsJobPayloadSchema>;

/**
 * The job for one draw still owing its receipts. Its dedupe key holds one such job per contest
 * still waiting for its first try, so a sweep that finds the draw again before it runs queues
 * nothing more.
 */
export function sweepstakesDrawReceiptsJob(jobs: Pick<BackgroundJobQueue, 'request'>, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS, { contestId }, {
    dedupeKey: `${BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS}:${contestId}`,
  });
}

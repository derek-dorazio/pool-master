/**
 * The job that draws one Sweepstakes still undrawn as its cutoff comes (#2700): its payload and the
 * request the automatic draw sweep queues. Its handler (`sweepstakes-draw-job-handler.ts`) is
 * `SelectionService.drawWhenDue`, which reads the contest again when the job runs, so one drawn
 * meanwhile by its commissioner, or whose cutoff moved later, draws nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const DrawSweepstakesJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type DrawSweepstakesJobPayload = z.infer<typeof DrawSweepstakesJobPayloadSchema>;

/**
 * The job for one Sweepstakes due its draw. Its dedupe key holds one such job per contest still
 * waiting for its first try, so a sweep that finds the contest again before it runs queues nothing more.
 */
export function drawSweepstakesJob(jobs: Pick<BackgroundJobQueue, 'request'>, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.DRAW_SWEEPSTAKES, { contestId }, {
    dedupeKey: `${BackgroundJobType.DRAW_SWEEPSTAKES}:${contestId}`,
  });
}

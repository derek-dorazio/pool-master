/**
 * The job that draws one squares board's numbers (#1773): its payload and the request the automatic
 * draw sweep queues. Its handler (`squares-draw-job-handler.ts`) is `SquaresService.drawWhenDue`, which reads the
 * board again when the job runs, so a board drawn meanwhile by its commissioner or by the claim
 * that filled it, or whose kickoff moved later, draws nothing and sends no second receipt.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const DrawSquaresBoardJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type DrawSquaresBoardJobPayload = z.infer<typeof DrawSquaresBoardJobPayloadSchema>;

/**
 * The job for one board due its draw. Its dedupe key holds one such job per board still waiting
 * for its first try, so a sweep that finds the board again before it runs queues nothing more.
 */
export function drawSquaresBoardJob(jobs: Pick<BackgroundJobQueue, 'request'>, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.DRAW_SQUARES_BOARD, { contestId }, {
    dedupeKey: `${BackgroundJobType.DRAW_SQUARES_BOARD}:${contestId}`,
  });
}

/**
 * The job that draws one contest still undrawn at its lock (#4560): its payload and the request the
 * automatic draw sweep queues. Its handler (`draw-contest-job-handler.ts`) reads the contest again
 * when the job runs, so one drawn meanwhile, or whose lock moved later, draws nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';

export const DrawContestJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type DrawContestJobPayload = z.infer<typeof DrawContestJobPayloadSchema>;

/**
 * The job for one contest due its draw. Its dedupe key holds one such job per contest still
 * waiting for its first try, so a sweep that finds the contest again before it runs queues nothing more.
 */
export function drawContestJob(jobs: JobRequests, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.DRAW_CONTEST, { contestId }, {
    dedupeKey: `${BackgroundJobType.DRAW_CONTEST}:${contestId}`,
  });
}

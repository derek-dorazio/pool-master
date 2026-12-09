/**
 * The job that reminds one league's commissioners that its Premium preview period is ending
 * (#2852): its payload and the request the preview notices sweep queues. Its handler is
 * `PlanPreviewNotices.remindLeague`, which reads the league again when the job runs, so a league
 * already reminded, or whose date moved, sends nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const PlanPreviewEndingJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
});
export type PlanPreviewEndingJobPayload = z.infer<typeof PlanPreviewEndingJobPayloadSchema>;

/**
 * The job for one league due a reminder. Its dedupe key holds one such job per league still
 * waiting for its first try, so a sweep that finds the league again before it runs queues nothing
 * more.
 */
export function planPreviewEndingJob(jobs: Pick<BackgroundJobQueue, 'request'>, leagueId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS, { leagueId }, {
    dedupeKey: `${BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS}:${leagueId}`,
  });
}

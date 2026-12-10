/**
 * The job that sends one league's commissioner notices (#2850): its payload and the request the
 * commissioner notices sweep queues. Its handler is `commissionerNoticesJobHandler` over
 * `CommissionerNotices.noticeLeague`, which works out that league's C1, C2, digest and C4 again
 * when the job runs, so a league told since sends nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const CommissionerNoticesJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
});
export type CommissionerNoticesJobPayload = z.infer<typeof CommissionerNoticesJobPayloadSchema>;

/**
 * The job for one league due a notice. Its dedupe key holds one such job per league still waiting
 * for its first try, so a sweep that finds the league again before it runs queues nothing more.
 */
export function commissionerNoticesJob(jobs: Pick<BackgroundJobQueue, 'request'>, leagueId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES, { leagueId }, {
    dedupeKey: `${BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES}:${leagueId}`,
  });
}

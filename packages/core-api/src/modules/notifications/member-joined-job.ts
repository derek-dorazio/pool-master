/**
 * The job that tells one league's commissioners of a busy day's joins not told at once (#2851):
 * its payload and the request the member joined sweep queues. Its handler is
 * `MemberJoinedNotices.tellNextDay`, which reads the league's joins again when the job runs, so a
 * league already told that day sends nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';

export const MemberJoinedNextDayJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
  /** The US Eastern date (YYYY-MM-DD) whose joins the email lists. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type MemberJoinedNextDayJobPayload = z.infer<typeof MemberJoinedNextDayJobPayloadSchema>;

/**
 * The job for one league's day of joins. Its dedupe key holds one such job per league and day
 * still waiting for its first try, so a sweep that finds the league again before it runs queues
 * nothing more.
 */
export function memberJoinedNextDayJob(jobs: Pick<BackgroundJobQueue, 'request'>, payload: MemberJoinedNextDayJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS, payload, {
    dedupeKey: `${BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS}:${payload.leagueId}:${payload.day}`,
  });
}

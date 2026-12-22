/**
 * The jobs that tell a league's commissioners of its joins. LEAGUE_MEMBER_JOINED_EMAIL (#3446)
 * tells of one join at once: the join says so (LEAGUE_MEMBER_JOINED) and this handler queues the
 * job in the join's own transaction, so a join that rolls back queues nothing and an email that
 * fails fails its job alone, which the runner retries. Its handler is
 * `MemberJoinedNotices.tellJoined`. LEAGUE_MEMBER_JOINED_EMAILS (#2851) tells of a busy day's joins
 * not told at once: the member joined sweep queues it, and its handler is
 * `MemberJoinedNotices.tellNextDay`, which reads the league's joins again when the job runs, so a
 * league already told that day sends nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { DomainEventType } from '../domain-events/domain-event';

/** One join: the league and the joiner, whose one membership of the league it is. */
export const MemberJoinedAtOnceJobPayloadSchema = z.object({
  leagueId: z.string().min(1),
  userId: z.string().min(1),
});
export type MemberJoinedAtOnceJobPayload = z.infer<typeof MemberJoinedAtOnceJobPayloadSchema>;

/**
 * Someone joined a league: its commissioners' at-once email, as a job of its own. The dedupe key
 * holds one job waiting per join; the email's outbox subject is the membership and when it
 * joined, so a job run again tells nobody twice.
 */
export const tellMemberJoinedHandler: DomainEventHandler<typeof DomainEventType.LEAGUE_MEMBER_JOINED> = {
  key: 'tell-member-joined',
  queues: [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL],
  jobs: ({ leagueId, userId }, { queue }) => [queue.request(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL, { leagueId, userId }, {
    dedupeKey: `${BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL}:${leagueId}:${userId}`,
  })],
};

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
export function memberJoinedNextDayJob(jobs: JobRequests, payload: MemberJoinedNextDayJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS, payload, {
    dedupeKey: `${BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS}:${payload.leagueId}:${payload.day}`,
  });
}

/**
 * The welcome email a league join sends the joiner (#3646), as a job of its own: the join says so
 * (LEAGUE_MEMBER_JOINED, with the league invitation it accepted) and this handler queues the job
 * in the join's own transaction, so a join that rolls back queues nothing and an email that fails
 * fails its job alone, which the runner retries. Its handler is `InvitationService.sendJoinWelcome`.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { DomainEventType } from '../domain-events/domain-event';
import type { InvitationService } from './invitation-service';

/** One join by a league invitation: the invitation accepted and the joiner, whose one membership of its league it is. */
export const JoinWelcomeJobPayloadSchema = z.object({
  leagueInvitationId: z.string().min(1),
  userId: z.string().min(1),
});
export type JoinWelcomeJobPayload = z.infer<typeof JoinWelcomeJobPayloadSchema>;

/**
 * Someone joined a league by accepting its invitation: their welcome email, as a job of its own.
 * The dedupe key holds one job waiting per invitation and joiner; the email's outbox subject is
 * the invitation and its recipient, so a job run again sends nobody a second welcome.
 */
export const welcomeJoinerHandler: DomainEventHandler<typeof DomainEventType.LEAGUE_MEMBER_JOINED> = {
  key: 'welcome-joiner',
  queues: [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL],
  when: ({ leagueInvitationId }) => leagueInvitationId !== null,
  jobs: ({ leagueInvitationId, userId }, { queue }) => leagueInvitationId === null ? [] : [
    queue.request(BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL, { leagueInvitationId, userId }, {
      dedupeKey: `${BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL}:${leagueInvitationId}:${userId}`,
    }),
  ],
};

/** The job's handler: a failed email fails the job and the runner tries it again, as any job's retry. */
export function joinWelcomeJobHandler(invitations: Pick<InvitationService, 'sendJoinWelcome'>) {
  return ({ leagueInvitationId, userId }: JoinWelcomeJobPayload): Promise<BackgroundJobAnswer> => invitations.sendJoinWelcome(leagueInvitationId, userId);
}

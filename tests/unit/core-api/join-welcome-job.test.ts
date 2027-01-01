import { expect } from '@jest/globals';
import { JobStartedAs, BackgroundJobType } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { joinWelcomeJobHandler, welcomeJoinerHandler } from '../../../packages/core-api/src/modules/leagues/join-welcome-job';
import { NOBODY_TOLD } from '../../support/domain-events';
import { inMemoryBackgroundJobs, TEST_JOB_START } from '../../support/in-memory-background-jobs';

const context = () => ({
  queue: new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START }),
  sportEventChanged: NOBODY_TOLD,
});
const joined = (leagueInvitationId: string | null) => ({ type: DomainEventType.LEAGUE_MEMBER_JOINED, leagueId: 'league-1', userId: 'user-1', leagueInvitationId });

describe('welcome-joiner, the joiner\'s welcome email after a league join', () => {
  it('queues one welcome job per invitation and joiner for a join by a league invitation, with ids only', async () => {
    const event = joined('invite-1');

    expect(welcomeJoinerHandler.when?.(event)).toBe(true);
    expect(await welcomeJoinerHandler.jobs(event, context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL,
      payload: { leagueInvitationId: 'invite-1', userId: 'user-1' },
      dedupeKey: 'LEAGUE_JOIN_SUCCESS_EMAIL:invite-1:user-1',
    })]);
  });

  it('queues no welcome for a join with no league invitation of its own, as a co-owner seated by a squad invitation', async () => {
    const event = joined(null);

    expect(welcomeJoinerHandler.when?.(event)).toBe(false);
    expect(await welcomeJoinerHandler.jobs(event, context())).toEqual([]);
  });

  it('runs the job by sending the welcome of its invitation to its joiner, answering what the send answered', async () => {
    const sendJoinWelcome = jest.fn().mockResolvedValue({ changedCount: 1, result: { welcomes: 1 } });

    await expect(joinWelcomeJobHandler({ sendJoinWelcome })({ leagueInvitationId: 'invite-1', userId: 'user-1' }))
      .resolves.toEqual({ changedCount: 1, result: { welcomes: 1 } });
    expect(sendJoinWelcome).toHaveBeenCalledWith('invite-1', 'user-1');
  });
});

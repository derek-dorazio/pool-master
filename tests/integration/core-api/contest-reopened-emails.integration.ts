/**
 * The "Picks are open again" email job (CONTEST_REOPENED_EMAILS, #1808), against Postgres. Since
 * #3078 a passed lock is frozen, so no contest goes from live back to open and nothing queues this
 * job; it stays until its retirement with its email (#3105), and is queued here by hand as a
 * stale job left from before would be.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ContestStatus, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { contestOnEvents } from '../../support/contest-rows';
import { enqueueOne } from '../../support/enqueue-one';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('CONTEST_REOPENED_EMAILS job', () => {
  it('[run-twice] queued again after it sent "Picks are open again", it sends no second email', async () => {
    const { league } = await seedLeagueWithTeams(1);
    const startsAt = new Date(Date.now() + 3 * DAY);
    const week = await seedFootballWeek({ games: 2, startDate: startsAt, status: SportEventStatus.SCHEDULED });
    const contest = await getPrisma().contest.create({
      data: {
        leagueId: league.id,
        ...(await contestOnEvents(getPrisma(), [week.event.id])),
        name: `Reopened ${randomUUID().slice(0, 8)}`,
        status: ContestStatus.OPEN,
        contestType: ContestType.PICK_EM,
        openedAt: new Date(0),
      },
    });
    expect(await enqueueOne(integrationBackgroundJobs().queue, BackgroundJobType.CONTEST_REOPENED_EMAILS, { contestId: contest.id, sportEventId: week.event.id, startsAt: startsAt.toISOString() })).toBe(true);

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CONTEST_REOPENED_EMAILS, { sportEventId: week.event.id });
  });
});

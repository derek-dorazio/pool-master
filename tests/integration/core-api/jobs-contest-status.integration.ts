/**
 * The contest status jobs run twice (rules/testing-rules.md §8A): a season of two weeks is played
 * and its first week completed through the app's own routes and job runner, then each job that ran
 * is queued again, as a second writer or a sweep would, and its second run writes nothing more.
 */
import { expect } from '@jest/globals';
import { BackgroundJobType, ContestStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { seasonPlayed } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('ACTIVATE_EVENT_CONTESTS job', () => {
  it('[run-twice] queued again after it took the season\'s contest live, it moves no contest and queues no second "contest started" email', async () => {
    const season = await seasonPlayed();
    await season.completeWeek(season.week1);
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.ACTIVE });

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: season.event.id });
  });
});

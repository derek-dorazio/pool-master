/**
 * `ContestRepository.countActiveByLeagues` against Postgres: the league list's active contest
 * counts, read once for every league listed (#3004).
 */
import { ContestStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedContest, seedEvent, seedLeague } from '../contracts/postgres-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('ContestRepository', () => {
  describe('countActiveByLeagues', () => {
    it('counts each league\'s OPEN and ACTIVE contests but not a DRAFT or COMPLETED one, leaves out a league with none, and reads no league it was not asked of', async () => {
      const eventId = await seedEvent();
      const busy = await seedLeague('Busy');
      const quiet = await seedLeague('Quiet');
      const unasked = await seedLeague('Unasked');
      await seedContest(busy.leagueId, [eventId], { status: ContestStatus.OPEN });
      await seedContest(busy.leagueId, [eventId], { status: ContestStatus.ACTIVE });
      await seedContest(busy.leagueId, [eventId], { status: ContestStatus.DRAFT });
      await seedContest(busy.leagueId, [eventId], { status: ContestStatus.COMPLETED });
      await seedContest(quiet.leagueId, [eventId], { status: ContestStatus.DRAFT });
      await seedContest(unasked.leagueId, [eventId], { status: ContestStatus.OPEN });

      const counts = await integrationAdapters().contests.countActiveByLeagues([busy.leagueId, quiet.leagueId]);

      expect(counts).toEqual(new Map([[busy.leagueId, 2]]));
    });

    it('answers an empty map for no leagues without a query', async () => {
      await expect(integrationAdapters().contests.countActiveByLeagues([])).resolves.toEqual(new Map());
    });
  });
});

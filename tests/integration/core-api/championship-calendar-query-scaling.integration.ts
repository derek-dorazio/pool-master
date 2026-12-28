/**
 * The championship calendar (#2021) and the current year's own read (#3979) each cost the same SQL
 * statements for a league with 2 contest years as for 20: its contests, closed years, slots still
 * to play and current Seasons are each read once. `rules/testing-rules.md` §9B *Query Scaling
 * Tests* says when a route needs one.
 */
import { CurrentChampionshipYearResponseSchema, type ChampionshipCalendarResponse } from '@poolmaster/shared/dto';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { anySeason } from '../../support/contest-rows';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A league with a contest in each of `years` championship years, live where `isLive` says (every
 * other one unless told) and the rest open, and a finished contest beside each, which the calendar reads only grouped by year.
 */
async function seedContestYears(years: number, isLive = (index: number) => index % 2 === 0) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(0);
  for (let index = 0; index < years; index += 1) {
    const season = await anySeason(prisma, 2040 + index);
    await prisma.contest.create({
      data: { leagueId: seeded.league.id, ...season, name: `Year ${String(index)} pool`, status: isLive(index) ? 'ACTIVE' : 'OPEN', contestType: 'TIERED' },
    });
    await prisma.contest.create({ data: { leagueId: seeded.league.id, ...season, name: `Year ${String(index)} final`, status: 'COMPLETED', contestType: 'TIERED' } });
  }
  return seeded;
}

describe('the championship calendar costs the same statements for 2 contest years as for 20', () => {
  it('GET the championship calendar: the same statements for 2 contest years as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/calendar',
      seed: (years) => seedContestYears(years),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/calendar`, commissioner),
      rowsShown: (response) => response.json<ChampionshipCalendarResponse>().years.flatMap((year) => year.unfinishedContests).length,
    });
  });

  it('GET the current championship year: the same statements for 2 contest years as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/leagues/{id}/championship/current-year',
      // Only the last year live, so the year answered shows how many years the read weighed.
      seed: (years) => seedContestYears(years, (index) => index === years - 1),
      call: ({ league, commissioner }) => get(`/api/v1/leagues/${league.id}/championship/current-year`, commissioner),
      rowsShown: (response) => okBody(response, CurrentChampionshipYearResponseSchema).currentYear ?? 0,
    });
  });
});

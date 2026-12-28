import { getChampionshipCalendar, getCurrentChampionshipYear } from '@poolmaster/contract/sdk';
import { CurrentChampionshipYearResponseSchema } from '@poolmaster/shared/dto';
import { ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { anySeason } from '../support/contest-rows';
import { CLOSED_YEAR_ROW } from '../support/points-profiles';

// The championship calendar (#2021) through the real route: the year the league is in now comes
// from its contests and closed years, and a new league's from the sport leagues' current Seasons,
// never from the clock. Which slot holds a year open is unit and integration tested.

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: the championship calendar (#2021)', () => {
  it('opens a new league on the earliest current Season year, then on its open contest year, prefers a year with a live contest, moves on once a year closes, and is for members only', async () => {
    const prisma = getFunctionalPrisma();
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Calendar Keeper', leagueName: `Calendar League ${Date.now()}` });
    const outsider = await buildRegisteredUser({ displayName: 'Calendar Outsider' });
    /** The calendar, once the current year's own route has named the same year (#3979). */
    const calendar = async () => {
      const answer = expectDefined((await getChampionshipCalendar({ client: commissioner.client, path: { id: league.id } })).data);
      const current = (await getCurrentChampionshipYear({ client: commissioner.client, path: { id: league.id } })).data;
      expect(CurrentChampionshipYearResponseSchema.parse(current)).toEqual({ currentYear: answer.currentYear });
      return answer;
    };

    const currentSeasons = await prisma.sportLeague.findMany({ where: { isActive: true, currentSeasonId: { not: null } }, select: { currentSeason: { select: { championshipYear: true } } } });
    const earliestCurrentSeason = Math.min(...currentSeasons.map((row) => expectDefined(row.currentSeason).championshipYear));
    expect(await calendar()).toEqual({ currentYear: earliestCurrentSeason, offeredYears: [earliestCurrentSeason], years: [{ championshipYear: earliestCurrentSeason, isClosed: false, settlesAt: null, closesAfter: [], unfinishedContests: [] }] });

    const { contestId: openId } = await seedContestFixture(league.id, { name: 'Open 2026 pool', contestType: ContestType.TIERED });
    const later = await anySeason(prisma, 2027);
    const liveLater = await prisma.contest.create({ data: { leagueId: league.id, ...later, name: 'Live 2027 pool', status: 'ACTIVE', contestType: 'TIERED' } });
    const opened = await calendar();
    expect(opened.currentYear).toBe(2027);
    expect(opened.years.map((year) => [year.championshipYear, year.isClosed, year.unfinishedContests])).toEqual([
      [2027, false, [{ contestId: liveLater.id, name: 'Live 2027 pool' }]],
      [2026, false, [{ contestId: openId, name: 'Open 2026 pool' }]],
    ]);

    await prisma.contest.update({ where: { id: liveLater.id }, data: { status: 'COMPLETED' } });
    expect((await calendar()).currentYear).toBe(2026);

    await prisma.leagueChampionshipYear.create({ data: { leagueId: league.id, championshipYear: 2026, closedAt: new Date(), ...CLOSED_YEAR_ROW } });
    const closed = await calendar();
    expect(closed.currentYear).toBe(2027);
    expect(closed.years.find((year) => year.championshipYear === 2026)).toEqual({ championshipYear: 2026, isClosed: true, settlesAt: null, closesAfter: [], unfinishedContests: [] });
    // The 2027 year is open, and its Seasons' slots carry no end date in this scenario, so it has
    // no settle date yet (#2666): the year cannot settle before its last game is scheduled.
    expect(closed.years.find((year) => year.championshipYear === 2027)?.settlesAt).toBeNull();

    expect((await getChampionshipCalendar({ throwOnError: false, client: outsider.client, path: { id: league.id } })).response?.status).toBe(403);
    expect((await getCurrentChampionshipYear({ throwOnError: false, client: outsider.client, path: { id: league.id } })).response?.status).toBe(403);
  });
});

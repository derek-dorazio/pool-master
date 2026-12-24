/**
 * Calendar weeks (#2142, slice 26.4), against real Postgres: the sync's slot read dates each
 * CALENDAR_WEEK slot by the one global week rule from its competition's fed first game, in a
 * fixed number of statements, and the reference data keeps every league's regular weeks before
 * its tournaments. No mocks.
 */
import { expect } from '@jest/globals';
import { calendarWeek, matchProviderSlots, ProviderSeasonType, seasonPlace, StartPrecision } from '@poolmaster/shared/domain';
import { PrismaSlotProviderMatchType } from '@prisma/client';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** The NBA sport league, by its seeded id. */
const NBA_SPORT_LEAGUE_ID = '09f45f12-11be-43ac-bfa6-70a53f6e0169';

/** A reference league's 2027 Season, its BALLDONTLIE mapping and its REGULAR Season competition. */
async function regularSeasonOf(sportLeagueId: string) {
  const prisma = getPrisma();
  const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true } });
  const season = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId, championshipYear: 2027 }, select: { id: true } });
  const regular = await prisma.sportLeagueSeasonCompetition.findFirstOrThrow({
    where: { sportLeagueSeasonId: season.id, competition: { code: 'REGULAR' } },
    select: { id: true },
  });
  return { mappingId: mapping.id, seasonId: season.id, regularId: regular.id };
}

describe('the sync\'s slot read of calendar weeks', () => {
  let regularId: string | null = null;
  afterEach(async () => {
    // The anchor is fed reference data: put the seeded Season back as it was.
    if (regularId !== null) await getPrisma().sportLeagueSeasonCompetition.update({ where: { id: regularId }, data: { firstGameAt: null } });
    regularId = null;
  });

  it('dates no week before the competition\'s first game is read, then dates each week by the global rule in the league\'s time zone, in the same statements', async () => {
    const prisma = getPrisma();
    const repository = new PrismaSportLeagueSeasonRepository(getAppPrisma());
    const nba = await regularSeasonOf(NBA_SPORT_LEAGUE_ID);
    regularId = nba.regularId;

    const before = await recordStatements(() => repository.findSyncSlots(nba.seasonId, nba.mappingId));
    // Tuesday 2026-10-20, 7:30 PM Eastern: the NBA's opening night.
    const opener = new Date('2026-10-20T23:30:00Z');
    await prisma.sportLeagueSeasonCompetition.update({ where: { id: nba.regularId }, data: { firstGameAt: opener } });
    const after = await recordStatements(() => repository.findSyncSlots(nba.seasonId, nba.mappingId));

    const weeks = (slots: typeof before.result) => slots.filter((slot) => slot.seasonCompetitionId === nba.regularId);
    expect(weeks(before.result).length).toBe(26);
    expect(weeks(before.result).every((slot) => slot.calendarWeek === null)).toBe(true);
    const week = (key: string) => after.result.find((slot) => slot.key === key)?.calendarWeek;
    expect(week('WEEK_1')).toEqual({ weekNumber: 1, startsAt: new Date('2026-10-19T04:00:00Z'), endsAt: new Date('2026-10-26T04:00:00Z') });
    expect(week('WEEK_26')).toEqual(calendarWeek(opener, 'America/New_York', 26));
    expect(after.result.filter((slot) => slot.seasonCompetitionId !== nba.regularId).every((slot) => slot.calendarWeek === null)).toBe(true);
    expect(after.statements.length).toBe(before.statements.length);
  });

  it('places an NBA regular-season game the feed names no week for in the Season slot of the week holding its tip-off in the league\'s time zone', async () => {
    const prisma = getPrisma();
    const nba = await regularSeasonOf(NBA_SPORT_LEAGUE_ID);
    regularId = nba.regularId;
    await prisma.sportLeagueSeasonCompetition.update({ where: { id: nba.regularId }, data: { firstGameAt: new Date('2026-10-20T23:30:00Z') } });
    const slots = await new PrismaSportLeagueSeasonRepository(getAppPrisma()).findSyncSlots(nba.seasonId, nba.mappingId);
    // Sunday 2026-11-01, 11 PM Eastern (after the clocks fell back): still Week 2, though Monday in UTC.
    const lateSunday = new Date('2026-11-02T04:00:00Z');

    const matches = matchProviderSlots([{ place: seasonPlace(ProviderSeasonType.REGULAR_SEASON), startsAt: lateSunday, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: lateSunday, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['1', '2'] }], slots);

    expect(matches.matched.map(({ slot }) => slot.key)).toEqual(['WEEK_2']);
  });
});

describe('calendar week reference data', () => {
  it('holds a first game only on a Season competition whose slots map by CALENDAR_WEEK', async () => {
    const anchored = await getPrisma().sportLeagueSeasonCompetition.findMany({
      where: { firstGameAt: { not: null } },
      select: { id: true, competition: { select: { slots: { select: { providerMappings: { where: { matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK }, select: { id: true } } } } } } },
    });

    expect(anchored.filter((row) => !row.competition.slots.some((slot) => slot.providerMappings.length > 0)).map((row) => row.id)).toEqual([]);
  });

  it('gives NCAA men\'s and women\'s basketball 18 regular-season weeks in every Season, each matched by CALENDAR_WEEK on BALLDONTLIE', async () => {
    const prisma = getPrisma();
    for (const urlSegment of ['ncaamb', 'ncaawb']) {
      const slots = await prisma.sportLeagueCompetitionSlot.findMany({
        where: { sportLeague: { urlSegment }, competition: { code: 'REGULAR' } },
        select: { weekNumber: true, _count: { select: { seasonSlots: true } }, providerMappings: { select: { matchType: true } } },
        orderBy: { weekNumber: 'asc' },
      });
      const seasons = await prisma.sportLeagueSeason.count({ where: { sportLeague: { urlSegment } } });

      expect(slots.map((slot) => slot.weekNumber)).toEqual(Array.from({ length: 18 }, (_, index) => index + 1));
      expect(slots.every((slot) => slot._count.seasonSlots === seasons && slot.providerMappings.every((mapping) => mapping.matchType === PrismaSlotProviderMatchType.CALENDAR_WEEK))).toBe(true);
    }
  });

  it('ends every league\'s last regular week, in every Season, before its earliest postseason or conference tournament window, so no tournament game lands in a week', async () => {
    const prisma = getPrisma();
    const weekly = await prisma.sportLeagueSeasonCompetition.findMany({
      where: { competition: { slots: { some: { providerMappings: { some: { matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK } } } } } },
      select: {
        firstGameAt: true,
        sportLeagueSeasonId: true,
        season: { select: { startsAt: true, championshipYear: true, sportLeague: { select: { urlSegment: true, timeZone: true } } } },
        slots: { where: { isTestData: false }, select: { definition: { select: { weekNumber: true } } } },
      },
    });
    expect(weekly.length).toBeGreaterThan(0);
    const late: string[] = [];
    for (const competition of weekly) {
      const earliestWindow = await prisma.sportLeagueSeasonCompetitionSlot.aggregate({
        where: { sportLeagueSeasonId: competition.sportLeagueSeasonId, windowStartsAt: { not: null } },
        _min: { windowStartsAt: true },
      });
      const windowStartsAt = earliestWindow._min.windowStartsAt;
      if (windowStartsAt === null) continue;
      // Until the first game is read, the Season's span start stands in for it: earlier, so a looser bound.
      const anchor = competition.firstGameAt ?? competition.season.startsAt;
      const lastWeek = Math.max(...competition.slots.map((slot) => slot.definition.weekNumber ?? 0));
      const { endsAt } = calendarWeek(anchor, competition.season.sportLeague.timeZone, lastWeek);
      if (endsAt > windowStartsAt) late.push(`${competition.season.sportLeague.urlSegment} ${String(competition.season.championshipYear)}`);
    }

    expect(late).toEqual([]);
  });

  it('keeps NCAA men\'s Week 18 clear of the conference tournaments when the season opens on the first Monday of November', async () => {
    const ncaamb = await getPrisma().sportLeague.findFirstOrThrow({ where: { urlSegment: 'ncaamb' }, select: { id: true, timeZone: true } });
    const { _min: earliest } = await getPrisma().sportLeagueSeasonCompetitionSlot.aggregate({
      where: { sportLeagueId: ncaamb.id, season: { championshipYear: 2027 }, windowStartsAt: { not: null } },
      _min: { windowStartsAt: true },
    });

    // Monday 2026-11-02, the 2027 season's opening night.
    expect(calendarWeek(new Date('2026-11-03T00:00:00Z'), ncaamb.timeZone, 18).endsAt.getTime()).toBeLessThanOrEqual(earliest.windowStartsAt?.getTime() ?? 0);
  });
});

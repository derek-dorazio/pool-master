/**
 * The first-game read (#2142, slice 26.4) against real Postgres: the Season store finds the
 * calendar-week competitions of the current and previous Season still without a first game, with
 * each Season's provider id and start and the competition's Week 1 slot, in the same statements
 * however many weeks; writes a first game once; and the read raises FIRST_GAME_NOT_FOUND on the
 * Week 1 slot at its cap and resolves it once the game is found. The provider is a stub; nothing
 * else is.
 */
import { allRead } from '../../support/feed-rows';
import { expect } from '@jest/globals';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, StartPrecision } from '@poolmaster/shared/domain';
import { SeasonFirstGameRead } from '../../../packages/core-api/src/modules/events/season-first-game-read';
import type { ProviderRegularSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { weeklyLeague } from '../../support/weekly-league';
import { integrationAdapters, asWriteRoute, cleanupTestData, getAppPrisma, getPrisma, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements } from '../statement-log';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

/** The read, then the write it answers, as the events sync runs them in its first-games part (#3005). */
const readThenWrite = async (read: Pick<SeasonFirstGameRead, 'read' | 'write'>, sportLeagueId: string, mappingId: string) => read.write(sportLeagueId, await read.read(sportLeagueId, mappingId));

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;

describe('the Season store\'s competitions awaiting a first game', () => {
  it('finds each calendar-week competition of the current and previous Season with no first game, with its Season\'s provider id and start and its Week 1 slot, and writes a first game once', async () => {
    const prisma = getPrisma();
    const { league, current, previous, mappingId, weeks } = await weeklyLeague(prisma, { weeks: 3, firstGameRead: false });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const awaiting = await seasons.findCompetitionsAwaitingFirstGame(league.id, mappingId ?? '');

    expect(awaiting.map(({ sportLeagueSeasonCompetitionId: _id, ...rest }) => rest).sort((left, right) => left.providerSeasonId.localeCompare(right.providerSeasonId))).toEqual([
      { sportLeagueSeasonId: previous, providerSeasonId: '2025', seasonStartsAt: new Date('2026-01-01T00:00:00Z'), weekOneSeasonSlotId: weeks[2026].get(1) },
      { sportLeagueSeasonId: current, providerSeasonId: '2026', seasonStartsAt: new Date('2027-01-01T00:00:00Z'), weekOneSeasonSlotId: weeks[2027].get(1) },
    ]);
    const [first] = awaiting;
    const opener = new Date('2026-01-06T00:30:00Z');
    await asWriteRoute(() => expect(seasons.recordFirstGame(first.sportLeagueSeasonCompetitionId, opener)).resolves.toBe(true));
    await expect(asWriteRoute(() => seasons.recordFirstGame(first.sportLeagueSeasonCompetitionId, new Date('2026-02-01T00:00:00Z')))).resolves.toBe(false);
    expect((await prisma.sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id: first.sportLeagueSeasonCompetitionId } })).firstGameAt).toEqual(opener);
    expect((await seasons.findCompetitionsAwaitingFirstGame(league.id, mappingId ?? '')).map((each) => each.sportLeagueSeasonCompetitionId)).not.toContain(first.sportLeagueSeasonCompetitionId);
  });

  it('[leaves-others] PrismaSportLeagueSeasonRepository.recordFirstGame writes its own competition\'s first game, leaving the other Season\'s competition awaiting one', async () => {
    const { league, mappingId } = await weeklyLeague(getPrisma(), { weeks: 3, firstGameRead: false });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;
    const [mine, other] = await seasons.findCompetitionsAwaitingFirstGame(league.id, mappingId ?? '');

    await asWriteRoute(() => expect(seasons.recordFirstGame(mine.sportLeagueSeasonCompetitionId, new Date('2026-01-06T00:30:00Z'))).resolves.toBe(true));

    expect((await getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({ where: { id: other.sportLeagueSeasonCompetitionId } })).firstGameAt).toBeNull();
  });

  it('finds none for a competition whose first game is read, and reads in the same statements for 2 weeks as for 20', async () => {
    const read = await weeklyLeague(getPrisma(), { weeks: 3 });
    const small = await weeklyLeague(getPrisma(), { weeks: 3, firstGameRead: false });
    const large = await weeklyLeague(getPrisma(), { weeks: 21, firstGameRead: false });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    await expect(seasons.findCompetitionsAwaitingFirstGame(read.league.id, read.mappingId ?? '')).resolves.toEqual([]);
    const few = await recordStatements(() => seasons.findCompetitionsAwaitingFirstGame(small.league.id, small.mappingId ?? ''));
    const many = await recordStatements(() => seasons.findCompetitionsAwaitingFirstGame(large.league.id, large.mappingId ?? ''));
    expect([few.result.length, many.result.length]).toEqual([2, 2]);
    expect(many.statements.length).toBe(few.statements.length);
  });

  it('fetches one week slot of each competition from the database, however many weeks it has', async () => {
    const small = await weeklyLeague(getPrisma(), { weeks: 3, firstGameRead: false });
    const large = await weeklyLeague(getPrisma(), { weeks: 21, firstGameRead: false });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    for (const { league, mappingId } of [small, large]) {
      const { statements } = await recordStatements(() => seasons.findCompetitionsAwaitingFirstGame(league.id, mappingId ?? ''));
      // The slots are read only by the joined statement that limits them per competition: a
      // statement of their own would fetch every week of every competition.
      const slotReads = statements.filter(({ sql }) => sql.includes('"sport_league_season_competition_slots"."id"') || sql.includes('"sport_league_season_competition_slots" AS'));
      expect(slotReads).toHaveLength(1);
      expect(slotReads[0].sql).toMatch(/LEFT JOIN LATERAL[\s\S]*LIMIT/);
    }
  });
});

describe('the first-game read', () => {
  it('raises one WARNING on the Week 1 slot when no week of the read holds a game, then writes the game and resolves it once the provider lists it', async () => {
    const prisma = getPrisma();
    const { league, current, mappingId, weeks } = await weeklyLeague(prisma, { weeks: 3, firstGameRead: false });
    // Only the current Season's competition awaits: the previous one's first game is read.
    await prisma.sportLeagueSeasonCompetition.updateMany({ where: { sportLeagueId: league.id, NOT: { sportLeagueSeasonId: current } }, data: { firstGameAt: new Date('2026-01-06T00:30:00Z') } });
    let listed: ProviderRegularSeasonGame[] = [];
    const read = new SeasonFirstGameRead({
      years: OPEN_CHAMPIONSHIP_YEARS,
      seasons: integrationAdapters(getAppPrisma()).sportLeagueSeasons,
      schedule: { listRegularSeasonGames: async (_league, _season, span) => allRead(listed.filter((game) => game.startsAt >= span.startsAt && game.startsAt < span.endsAt)) },
      findings: integrationSyncFindings(),
      now: () => new Date('2027-06-01T00:00:00Z'),
    });
    const finding = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND },
      select: { severity: true, status: true, seasonSlotId: true, providerId: true },
    });

    await expect(readThenWrite(read, league.id, mappingId ?? '')).resolves.toEqual(['NOT_FOUND']);
    expect(await finding()).toEqual([{ severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, seasonSlotId: weeks[2027].get(1), providerId: null }]);

    const opener = new Date(new Date('2027-01-01T00:00:00Z').getTime() + 10 * DAY);
    listed = [{ providerGameId: '1', startsAt: opener, startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['home', 'away'] }];
    await asWriteRoute(() => expect(readThenWrite(read, league.id, mappingId ?? '')).resolves.toEqual(['RECORDED']));
    expect((await finding()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    expect((await prisma.sportLeagueSeasonCompetition.findFirstOrThrow({ where: { sportLeagueSeasonId: current, firstGameAt: { not: null } } })).firstGameAt).toEqual(opener);
  });
});

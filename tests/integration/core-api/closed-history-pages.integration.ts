/**
 * The league's history, championship and cup pages of a year that is over, through their routes
 * (#3971): once the year has closed and its cup is crowned by their own jobs, they show what those
 * saved, whatever happens to the contests, finishes, names and points profile since.
 */
import { randomUUID } from 'node:crypto';
import {
  ChampionshipResponseSchema,
  ContestFinishedYearsResponseSchema, ContestResultListResponseSchema,
  FinishedContestListResponseSchema,
  CupListResponseSchema,
  CupSquadPointsResponseSchema,
  HistorySummaryResponseSchema,
  PerpetualTrophyListResponseSchema,
  RecordListResponseSchema,
  SquadHistoryResponseSchema,
  SquadLatestContestsResponseSchema,
  SquadRecurringContestsResponseSchema,
  SquadYearResponseSchema,
} from '@poolmaster/shared/dto';
import { BackgroundJobType, ContestStatus, ContestType, CupContestCount, CupTrophy, RecordType, ScoringDefinition, SeasonScheduleState, SeasonSlotStatus, Sport, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { contestOnEvents, writeFixtureConfiguration } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { asTestLaidJob } from '../../support/in-memory-background-jobs';
import { TOP_TEN_PROFILE } from '../../support/points-profiles';
import { writeSquadFinishes } from '../../support/settled-standings';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { createEventOnSlots } from '../../support/slotted-events';
import { testSlotIdIn } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { championshipYearCloser } from '../closed-league-years';
import {
  asJobUnit,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  ensureSeasonCupDefinition,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { recordStatements, type RecordedStatement, statementsOn, statementTarget, StatementVerb } from '../statement-log';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const YEAR = 2025;
const CLOSED_AT = new Date('2026-02-10T12:00:00.000Z');

/** A league of three teams with two final contests of the year on a sports league of its own, whose one cup counts both. */
async function playedYear() {
  const prisma = getPrisma();
  const { league, commissioner, squads, suffix } = await seedLeagueWithTeams(3);
  const [ann, bo, cy] = squads.map((squad) => squad.id) as [string, string, string];
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Closed Tour ${suffix}`, championshipYear: YEAR });
  const seasonId = expectDefined((await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } })).currentSeasonId);
  await prisma.sportLeagueSeason.update({ where: { id: seasonId }, data: { scheduleState: SeasonScheduleState.COMPLETE } });
  const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
  const counting = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED, countsInCups: true, coverageMode: TemplateCoverageMode.ONE_SLOT }, orderBy: { id: 'asc' }, select: { id: true } });
  /** A final contest on a finished real slot of its own that starts on the day of April, its teams placed in the order given. */
  const contest = async (name: string, day: number, placed: readonly string[]) => {
    const endsAt = new Date(Date.UTC(YEAR, 3, day + 3));
    const seasonSlotId = await testSlotIdIn(prisma, sportLeague.id, seasonId, new Date(Date.UTC(YEAR, 3, day)), endsAt, false);
    // A slot that awards a trophy, so its contest is a run of one.
    await prisma.sportLeagueCompetitionSlot.updateMany({ where: { seasonSlots: { some: { id: seasonSlotId } } }, data: { awardsTrophy: true } });
    const event = await createEventOnSlots(prisma, { name: `${name} ${suffix}`, sportLeagueId: sportLeague.id, sportLeagueSeasonId: seasonId, seasonSlotIds: [seasonSlotId] });
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    const { id } = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name, status: ContestStatus.COMPLETED, contestType: ContestType.TIERED, endsAt, settledAt: endsAt },
      select: { id: true },
    });
    await writeFixtureConfiguration(prisma, {
      contestId: id,
      templateId: counting.id,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
      maxEntriesPerSquad: null,
      scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
    });
    await prisma.contestEntry.createMany({ data: placed.map((squadId) => ({ contestId: id, squadId, entryNumber: 1, name: 'Entry 1' })) });
    await writeSquadFinishes(prisma, id, finishesOf(league.id, id, placed));
    return { id, seasonSlotId };
  };
  const masters = await contest('Masters pool', 10, [ann, bo, cy]);
  const open = await contest('Open pool', 20, [bo, ann]);
  const cup = await prisma.cup.create({ data: { leagueId: league.id, sportLeagueId: sportLeague.id, sportLeagueSeasonId: seasonId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeague.id, prisma) }, select: { id: true } });
  return { league, commissioner, sportLeague, cup, masters, open, squadIds: { ann, bo, cy } };
}

function finishesOf(leagueId: string, contestId: string, placed: readonly string[]) {
  return placed.map((squadId, index) => ({ leagueId, championshipYear: YEAR, squadId, contestId, place: index + 1, tiedCount: 1, rankedEntryCount: placed.length }));
}

/** Every page that shows the year: the championship, the years its contest lists offer and the lists, the cups, a team's points in the cup, the summary, the records, the trophies, and a team's year, latest contests, history and recurring contests. */
async function pagesOf({ league, commissioner, cup, squadIds }: Awaited<ReturnType<typeof playedYear>>) {
  const read = (path: string) => get(`/api/v1/leagues/${league.id}/${path}`, commissioner);
  return {
    championship: okBody(await read(`championship/${String(YEAR)}`), ChampionshipResponseSchema).championship,
    cups: okBody(await read(`cups/?championshipYear=${String(YEAR)}`), CupListResponseSchema).cups,
    cupPoints: okBody(await read(`cups/${cup.id}/squads/${squadIds.ann}`), CupSquadPointsResponseSchema).squadPoints,
    contestYears: okBody(await read('history/contest-years'), ContestFinishedYearsResponseSchema).years,
    yearContests: okBody(await read(`history/contests?year=${String(YEAR)}`), ContestResultListResponseSchema).contests,
    finishedContests: okBody(await read(`history/finished-contests?year=${String(YEAR)}`), FinishedContestListResponseSchema).contests,
    countedContests: okBody(await read(`history/squads/${squadIds.bo}/counted-contests?year=${String(YEAR)}`), ContestResultListResponseSchema).contests,
    enteredContests: okBody(await read(`history/squads/${squadIds.cy}/entered-contests?year=${String(YEAR)}`), ContestResultListResponseSchema).contests,
    latestContests: okBody(await read(`history/squads/${squadIds.ann}/latest-contests`), SquadLatestContestsResponseSchema),
    records: okBody(await read('history/records'), RecordListResponseSchema).records,
    trophies: okBody(await read('history/trophies'), PerpetualTrophyListResponseSchema).trophies,
    recurring: okBody(await read(`history/squads/${squadIds.bo}/recurring-contests`), SquadRecurringContestsResponseSchema).sportLeagues,
    summary: okBody(await read('history/summary'), HistorySummaryResponseSchema).summary,
    squadYear: okBody(await read(`history/squads/${squadIds.bo}?year=${String(YEAR)}`), SquadYearResponseSchema).squadYear,
    squadHistory: okBody(await read(`history/squads/${squadIds.bo}/years`), SquadHistoryResponseSchema).squadHistory,
  };
}

/** Crowns the year's cup by its finished slot's job and closes the year by the year-end job's service. */
async function endTheYear({ league, sportLeague, open }: Awaited<ReturnType<typeof playedYear>>): Promise<void> {
  const { queue } = integrationBackgroundJobs();
  await asJobUnit(() => queue.enqueueAll([asTestLaidJob(() => queue.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: sportLeague.id, seasonSlotId: open.seasonSlotId }, { dedupeKey: null }))]));
  await drainBackgroundJobs();
  await expect(championshipYearCloser(() => CLOSED_AT).closeJobYear({ leagueId: league.id, championshipYear: YEAR })).resolves.toEqual({ changedCount: 1 });
}

describe('the pages of a year that is over (#3971)', () => {
  it('show the same places, points and names once the year closes as they showed the moment before, now final', async () => {
    const year = await playedYear();
    const before = await pagesOf(year);

    await endTheYear(year);
    const after = await pagesOf(year);

    const placesOf = (pages: typeof before) => ({
      championship: pages.championship.standings.map((row) => [row.squadName, row.displayPosition, row.points, row.finishes, row.played]),
      cup: pages.cups.map((cup) => [cup.id, cup.sportLeagueName, cup.standings.map((row) => [row.squadName, row.displayPosition, row.points, row.pointsAfter])]),
      cupContests: pages.cups.flatMap((cup) => cup.contests.map((row) => [row.contestId, row.name, row.count, row.winners.map((winner) => winner.squadName)])),
      cupPoints: pages.cupPoints.contests.map((row) => [row.contestId, row.name, row.displayPlace, row.points]),
      medals: pages.squadHistory.medals,
      lists: [pages.yearContests, pages.finishedContests, pages.countedContests, pages.enteredContests, pages.latestContests.contests].map((rows) => rows.map(({ id: _id, ...row }) => row)),
      // Championships are counted once a year is over, so that record is new with the close.
      records: pages.records.filter((record) => record.type !== RecordType.MOST_CHAMPIONSHIPS),
      trophies: pages.trophies,
      recurring: pages.recurring.map((sportLeague) => sportLeague.recurringContests.map((contest) => [contest.name, contest.seasons.map((season) => season.finishes.map((row) => [row.contestId, row.place]))])),
      squadPlaces: pages.squadYear.championship?.standing.displayPosition,
    });
    expect(before.championship.isOver).toBe(false);
    expect(after.championship.isOver).toBe(true);
    expect(after.cups.map((cup) => cup.crownedAt === null)).toEqual([false]);
    expect(placesOf(after)).toEqual(placesOf(before));
    // Two contests: a 1st and a 2nd for each of the first two teams, a 3rd for the last.
    expect(after.championship.standings.map((row) => [row.displayPosition, row.points])).toEqual([['T1', 1800], ['T1', 1800], ['3', 650]]);
    // Both contests on the year's two lists, both the second team counted in, the one the last team entered, and the first team's newest.
    expect([after.yearContests, after.finishedContests, after.countedContests, after.enteredContests, after.latestContests.contests].map((rows) => rows.map((row) => row.name))).toEqual([['Open pool', 'Masters pool'], ['Open pool', 'Masters pool'], ['Open pool', 'Masters pool'], ['Masters pool'], ['Open pool', 'Masters pool']]);
    expect(after.trophies.map((trophy) => trophy.plates.map((plate) => plate.winners.length))).toEqual([[1], [1]]);
    expect(after.recurring.flatMap((sportLeague) => sportLeague.recurringContests)).toHaveLength(2);
    expect(after.records.length).toBeGreaterThan(0);
    expect(after.squadHistory.trophies).toHaveLength(2);
    expect(after.squadYear.cups.map((cup) => cup.standing.trophy)).toEqual([CupTrophy.CHAMPION]);
  });

  it('stay exactly as the close saved them when a contest\'s finishes are rewritten, its name, the championship\'s and the sports league\'s change, the league moves to another points profile and a team joins', async () => {
    const prisma = getPrisma();
    const year = await playedYear();
    await endTheYear(year);
    const saved = await pagesOf(year);
    const { league, sportLeague, masters, commissioner, squadIds: { ann, bo, cy } } = year;

    await writeSquadFinishes(prisma, masters.id, finishesOf(league.id, masters.id, [cy, bo, ann]));
    await prisma.contest.update({ where: { id: masters.id }, data: { name: 'Renamed since', endsAt: new Date(Date.UTC(YEAR, 10, 1)) } });
    await prisma.league.update({ where: { id: league.id }, data: { cupName: 'Renamed Cup', platformPointsProfileId: TOP_TEN_PROFILE.id } });
    await prisma.sportLeague.update({ where: { id: sportLeague.id }, data: { name: `Renamed Tour ${randomUUID().slice(0, 8)}` } });
    await prisma.squad.create({ data: { leagueId: league.id, name: 'Joined since', createdBy: commissioner.user.id } });

    expect(await pagesOf(year)).toEqual(saved);
  });

  it('keep the year\'s contests by their saved names once every one is gone, the year still offered, with no contest to link to, and every place and point they gave', async () => {
    const prisma = getPrisma();
    const year = await playedYear();
    await endTheYear(year);
    const saved = await pagesOf(year);
    const gone = [year.masters.id, year.open.id];
    expect(saved.contestYears).toEqual([YEAR]);

    await prisma.contestSquadFinish.deleteMany({ where: { contestId: { in: gone } } });
    await prisma.contestConfiguration.deleteMany({ where: { contestId: { in: gone } } });
    await prisma.contestEntry.deleteMany({ where: { contestId: { in: gone } } });
    await prisma.contest.deleteMany({ where: { id: { in: gone } } });

    // Every page is as it was but for the links to the contests.
    const unlinked: unknown = JSON.parse(gone.reduce((pages, id) => pages.replaceAll(`"contestId":"${id}"`, '"contestId":null'), JSON.stringify(saved)));
    expect(unlinked).not.toEqual(saved);
    expect(await pagesOf(year)).toEqual(unlinked);
    expect(saved.cups.flatMap((cup) => cup.contests.map((row) => [row.name, row.count]))).toEqual([['Masters pool', CupContestCount.COUNTED], ['Open pool', CupContestCount.COUNTED]]);
  });
});

/** What a page of the open years is worked out from, which it hands to each of its parts rather than have them read it again. */
const PAGE_INPUTS = ['leagues', 'league_championship_years', 'platform_championship_profiles', 'platform_points_profiles', 'platform_points_profile_places'];

describe('the pages of a league\'s open years (#3983)', () => {
  it.each([
    ['the All years summary', () => 'summary', []],
    // The cups' places and the trophies' runs are two questions about contests, so where both
    // answer the same ones their slot links, setups, Season and sports league are read for each.
    ['a team\'s whole history', (squadId: string) => `squads/${squadId}/years`, ['contest_configurations', 'contest_season_slots', 'sport_league_seasons', 'sport_leagues']],
    ['a team\'s year', (squadId: string) => `squads/${squadId}?year=${String(YEAR)}`, []],
  ])('%s reads the league\'s teams, years and profiles once, and no whole sports league', async (_page, pathOf, readForTwoQuestions) => {
    const { league, commissioner, squadIds } = await playedYear();
    const path = `/api/v1/leagues/${league.id}/history/${pathOf(squadIds.bo)}`;

    const { result, statements } = await recordStatements(() => get(path, commissioner));

    expect(result.statusCode).toBe(200);
    // The same rows asked for, whatever order a read lists their ids in.
    const askedOf = ({ sql, params }: RecordedStatement) => `${sql} ${params.replace(/[[\]]/g, '').split(',').sort().join(',')}`;
    const asked = statements.map(askedOf);
    const readTwice = statements.filter((_statement, index) => asked.indexOf(asked[index] ?? '') !== index);
    expect(new Set(readTwice.map((statement) => statementTarget(statement)))).toEqual(new Set(readForTwoQuestions.map((table) => `SELECT ${table}`)));
    expect(statementsOn(statements, StatementVerb.SELECT, 'squads').filter(({ sql }) => sql.includes('"squads"."league_id" = '))).toHaveLength(1);
    for (const table of PAGE_INPUTS) expect([table, statementsOn(statements, StatementVerb.SELECT, table).filter(({ sql }, index, all) => all.findIndex((other) => other.sql === sql) !== index)]).toEqual([table, []]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_league_sync_providers')).toEqual([]);
  });

  it('read every finish once for the places, and for a team\'s plates and the trophies page only who came 1st', async () => {
    const { league, commissioner, squadIds, masters, open } = await playedYear();
    const finishReads = async (page: string) => {
      const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${league.id}/history/${page}`, commissioner));
      expect(result.statusCode).toBe(200);
      return statementsOn(statements, StatementVerb.SELECT, 'contest_squad_finishes').map(({ sql, params }) => ({
        winnersOnly: sql.includes('"contest_squad_finishes"."place" = '),
        ofTheseContests: [masters.id, open.id].every((id) => params.includes(id)),
      }));
    };
    const everyFinish = { winnersOnly: false, ofTheseContests: false };
    const winners = { winnersOnly: true, ofTheseContests: true };

    await expect(finishReads('summary')).resolves.toEqual([everyFinish]);
    await expect(finishReads(`squads/${squadIds.bo}?year=${String(YEAR)}`)).resolves.toEqual([everyFinish]);
    await expect(finishReads(`squads/${squadIds.bo}/years`)).resolves.toEqual([everyFinish, winners]);
    await expect(finishReads('trophies')).resolves.toEqual([winners]);
  });

  it('read, for a team\'s recurring contests, its own finishes and the 1st places that say how many were ranked, and in a closed year its own alone', async () => {
    const world = await playedYear();
    const { league, commissioner, squadIds, masters, open } = world;
    const page = `/api/v1/leagues/${league.id}/history/squads/${squadIds.cy}/recurring-contests`;
    const read = async (table: string) => {
      const { result, statements } = await recordStatements(() => get(page, commissioner));
      const contests = okBody(result, SquadRecurringContestsResponseSchema).sportLeagues.flatMap((sportLeague) => sportLeague.recurringContests);
      return {
        finishes: contests.map((contest) => contest.seasons.map((season) => season.finishes.map((finish) => [finish.place, finish.rankedEntryCount]))),
        reads: statementsOn(statements, StatementVerb.SELECT, table).map(({ sql, params }) => [sql.includes(`"${table}"."squad_id" = `), params.includes(squadIds.cy)]),
      };
    };
    // Third of three in the Masters pool, and not in the Open pool.
    const finishes = [[[[3, 3]]], [[]]];

    await expect(read('contest_squad_finishes')).resolves.toEqual({ finishes, reads: [[true, true]] });
    await endTheYear(world);
    await expect(read('league_championship_year_contest_finishes')).resolves.toEqual({ finishes, reads: [[true, true]] });
    const { statements } = await recordStatements(() => get(page, commissioner));
    expect(statements.filter(({ params }) => params.includes(masters.id) || params.includes(open.id))).toEqual([]);
  });

  it('read no contest or finish of a year that has closed', async () => {
    const world = await playedYear();
    await endTheYear(world);
    for (const page of ['summary', `squads/${world.squadIds.bo}/years`, `squads/${world.squadIds.bo}?year=${String(YEAR)}`]) {
      const { result, statements } = await recordStatements(() => get(`/api/v1/leagues/${world.league.id}/history/${page}`, world.commissioner));
      expect(result.statusCode).toBe(200);
      expect(statements.filter(({ params }) => params.includes(world.masters.id) || params.includes(world.open.id))).toEqual([]);
    }
  });
});

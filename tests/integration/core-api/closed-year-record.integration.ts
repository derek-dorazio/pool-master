/**
 * The closed championship year's and the crowned cup's own records against Postgres (#3971): what
 * the year close and the crowning write, once, so that History, trophies, cups and records never
 * read a contest, an entry, a Season or an event of a year that is over.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ClosedYearContestRecord, CrownedCupContestRecord, LeagueChampionshipYearRecord } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, ContestType } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { PrismaChampionshipRepository } from '../../../packages/core-api/src/adapters/prisma-championship-repository';
import { PrismaLeagueChampionshipYearRepository } from '../../../packages/core-api/src/adapters/prisma-league-championship-year-repository';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { anySeason, contestOnEvents, contestTemplateId, fixtureTemplateId } from '../../support/contest-rows';
import { testDomainEvents } from '../../support/domain-events';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { calledVia } from '../../support/in-memory-background-jobs';
import { rowLocksOver } from '../../support/lock-code';
import { CLOSED_ON_DEFAULTS, emptyYearRecord, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { writeSquadFinishes } from '../../support/settled-standings';
import { createSlottedEvent } from '../../support/slotted-events';
import {
  asWriteRouteCalls,
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  viaJobUnit,
  withoutJsonBodyHeaders,
} from '../helpers';
import { expectSameStatementCount } from '../query-scaling';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const YEAR = 2025;
const ENDED = new Date('2025-04-13T23:00:00.000Z');
const CLOSED_AT = new Date('2026-02-10T12:00:00.000Z');

const years = () => asWriteRouteCalls(new PrismaLeagueChampionshipYearRepository(getAppPrisma()));
const cupRepo = () => asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));

/** A league with `teams` teams, on the default profiles. */
async function seedLeague(teams: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Year', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Closed Cup', leagueCode: `CY${suffix.toUpperCase()}`, name: `Closed Year League ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER' } });
  await prisma.squad.createMany({ data: Array.from({ length: teams }, (_unused, index) => ({ leagueId: league.id, name: `Team ${suffix} ${String(index + 1).padStart(2, '0')}`, createdBy: commissioner.user.id })) });
  const squads = await prisma.squad.findMany({ where: { leagueId: league.id }, orderBy: { name: 'asc' }, select: { id: true } });
  return { league, squadIds: squads.map((squad) => squad.id), key: { leagueId: league.id, championshipYear: YEAR } };
}

/**
 * A final tiered contest of the year in the league, made from the fixture setup, with one entry a
 * team: the teams in `placed` finish in that order, the rest entered and were not ranked.
 */
async function finalContest(leagueId: string, name: string, entered: readonly string[], placed: readonly string[], settledAt = ENDED) {
  const prisma = getPrisma();
  const contest = await prisma.contest.create({
    data: { leagueId, ...(await anySeason(prisma, YEAR)), name, status: 'COMPLETED', contestType: 'TIERED', endsAt: settledAt, settledAt },
    select: { id: true },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
    },
  });
  if (entered.length > 0) {
    await prisma.contestEntry.createMany({ data: entered.map((squadId) => ({ contestId: contest.id, squadId, entryNumber: 1, name: 'Entry 1' })) });
  }
  await writeSquadFinishes(prisma, contest.id, placed.map((squadId, index) => ({
    leagueId, championshipYear: YEAR, squadId, contestId: contest.id, place: index + 1, tiedCount: 1, rankedEntryCount: placed.length,
  })));
  return contest.id;
}

/** One contest of a year's close record, as `yearCloseRecordOf` would build it for a contest seeded by `finalContest`. */
function contestRecord(contestId: string, season: { sportLeagueId: string; sportLeagueSeasonId: string }, overrides: Partial<ClosedYearContestRecord> = {}): ClosedYearContestRecord {
  return {
    contestId,
    contestName: 'Masters Tiered',
    contestType: ContestType.TIERED,
    setupName: 'Tiered Picks',
    trophyTemplateId: null,
    trophySlotDefinitionIds: [],
    sportLeagueId: season.sportLeagueId,
    sportLeagueName: 'Fixture Tour',
    sportLeagueSeasonId: season.sportLeagueSeasonId,
    seasonName: '2025',
    previousSeasonId: null,
    eventName: 'Masters Tournament 2025',
    eventWeekNumber: null,
    soleSlotName: 'Masters',
    endedAt: ENDED,
    settledAt: ENDED,
    entryCount: 0,
    rankedEntryCount: 0,
    championshipCount: ContestResultCount.NO_RESULT,
    countedInCup: false,
    finishes: [],
    ...overrides,
  };
}

/** The Season a contest is in, with its sports league. */
async function seasonOf(contestId: string) {
  const { sportLeagueSeason } = await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { sportLeagueSeason: { select: { id: true, sportLeagueId: true } } } });
  return { sportLeagueId: sportLeagueSeason.sportLeagueId, sportLeagueSeasonId: sportLeagueSeason.id };
}

/** How many rows the closed year holds in each of its tables. */
async function closedRowCounts(leagueId: string) {
  const prisma = getPrisma();
  const ofLeague = { leagueChampionshipYear: { leagueId } };
  return {
    years: await prisma.leagueChampionshipYear.count({ where: { leagueId } }),
    standings: await prisma.leagueChampionshipYearStanding.count({ where: ofLeague }),
    contests: await prisma.leagueChampionshipYearContest.count({ where: ofLeague }),
    trophySlots: await prisma.leagueChampionshipYearContestTrophySlot.count({ where: { yearContest: ofLeague } }),
    finishes: await prisma.leagueChampionshipYearContestFinish.count({ where: { yearContest: ofLeague } }),
  };
}

describe('PrismaLeagueChampionshipYearRepository.readCloseContests (#3971)', () => {
  it('answers the year\'s final contests in the order they settled, each with its setup, Season, covered slot, event, entered squads and finishes, and no contest still live, of another year or of another league', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(3);
    const [ann, bo, cy] = squadIds as [string, string, string];
    const edition = await freshEventEdition(prisma, { championshipYear: YEAR });
    const event = await createSlottedEvent(prisma, { ...edition, name: `Close Read Open ${randomUUID().slice(0, 8)}`, slots: [{ startsAt: new Date('2025-04-10T12:00:00.000Z') }] });
    const onEvent = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: 'On its event', status: 'COMPLETED', contestType: 'TIERED', endsAt: ENDED, settledAt: new Date('2025-04-14T00:00:00.000Z') },
      select: { id: true },
    });
    const earlier = await finalContest(league.id, 'Settled first', [ann, bo, cy], [bo, ann], new Date('2025-03-01T00:00:00.000Z'));
    await prisma.contest.create({ data: { leagueId: league.id, ...(await anySeason(prisma, YEAR)), name: 'Still live', status: 'ACTIVE', contestType: 'TIERED' } });
    await prisma.contest.create({ data: { leagueId: league.id, ...(await anySeason(prisma, YEAR + 1)), name: 'Next year', status: 'COMPLETED', contestType: 'TIERED', endsAt: ENDED, settledAt: ENDED } });
    const other = await seedLeague(1);
    await finalContest(other.league.id, 'Another league', [], []);

    const rows = await years().readCloseContests(key);

    expect(rows.map((row) => row.name)).toEqual(['Settled first', 'On its event']);
    const [first, second] = rows as [typeof rows[number], typeof rows[number]];
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: first.sportLeagueId, contestType: ContestType.TIERED });
    const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { name: true, coverageMode: true } });
    expect(first).toMatchObject({
      id: earlier,
      contestType: ContestType.TIERED,
      template: { id: templateId, name: template.name, coverageMode: template.coverageMode },
      slotDefinitions: [],
      event: null,
      season: { id: (await anySeason(prisma, YEAR)).sportLeagueSeasonId },
      endedAt: new Date('2025-03-01T00:00:00.000Z'),
      settledAt: new Date('2025-03-01T00:00:00.000Z'),
      entryCount: 3,
      finishes: [
        { squadId: bo, place: 1, tiedCount: 1, rankedEntryCount: 2 },
        { squadId: ann, place: 2, tiedCount: 1, rankedEntryCount: 2 },
      ],
    });
    expect([...first.enteredSquadIds].sort()).toEqual([ann, bo, cy].sort());
    // A contest with no setup, on one event: its one covered slot definition and its event's name.
    expect(second).toMatchObject({ id: onEvent.id, template: null, event: { name: event.name, weekName: null }, entryCount: 0, enteredSquadIds: [], finishes: [] });
    expect(second.slotDefinitions).toHaveLength(1);
    expect(second.sportLeagueId).toBe(edition.sportLeagueId);
    expect(second.season.id).toBe(edition.sportLeagueSeasonId);
  });

  it('names the Season before a contest\'s own in its sports league, and none for the league\'s first', async () => {
    const prisma = getPrisma();
    const { league, key } = await seedLeague(1);
    const contestId = await finalContest(league.id, 'Has a year before', [], []);
    const { sportLeagueId } = await seasonOf(contestId);
    const seasons = await prisma.sportLeagueSeason.findMany({ where: { sportLeagueId, championshipYear: { lt: YEAR } }, orderBy: { championshipYear: 'desc' }, select: { id: true } });
    const before = seasons.at(0)?.id ?? await fixtureSeasonId(prisma, sportLeagueId, YEAR - 1);

    const row = expectDefined((await years().readCloseContests(key)).at(0));

    expect(row.previousSeasonId).toBe(before);
  });
});

describe('PrismaLeagueChampionshipYearRepository.readCloseSquads (#3971)', () => {
  it('answers every squad of the league with its name and status, an inactive one included, and no squad of another league', async () => {
    const prisma = getPrisma();
    const { league, squadIds } = await seedLeague(2);
    const [ann, bo] = squadIds as [string, string];
    await prisma.squad.update({ where: { id: bo }, data: { status: 'INACTIVE' } });
    await seedLeague(1);

    const rows = await years().readCloseSquads(league.id);

    const names = new Map((await prisma.squad.findMany({ where: { leagueId: league.id }, select: { id: true, name: true } })).map((squad) => [squad.id, squad.name]));
    expect([...rows].sort((left, right) => left.name.localeCompare(right.name))).toEqual([
      { id: ann, name: names.get(ann), status: 'ACTIVE' },
      { id: bo, name: names.get(bo), status: 'INACTIVE' },
    ]);
  });
});

describe('PrismaLeagueChampionshipYearRepository.close (#3971)', () => {
  it('writes the year, its standings with their tallies, its contests, their trophy slots and each squad\'s finish in one close, and a second close writes nothing', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(3);
    const [ann, bo, cy] = squadIds as [string, string, string];
    const edition = await freshEventEdition(prisma, { championshipYear: YEAR });
    const event = await createSlottedEvent(prisma, { ...edition, name: `Close Write Open ${randomUUID().slice(0, 8)}`, slots: [{ startsAt: new Date('2025-04-10T12:00:00.000Z') }] });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: 'Masters Tiered', status: 'COMPLETED', contestType: 'TIERED', endsAt: ENDED, settledAt: ENDED },
      select: { id: true },
    });
    const read = expectDefined((await years().readCloseContests(key)).at(0));
    const slotDefinitionId = expectDefined(read.slotDefinitions.at(0)).id;
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: edition.sportLeagueId, contestType: ContestType.TIERED });
    const record: LeagueChampionshipYearRecord = {
      ...CLOSED_ON_DEFAULTS,
      standings: [
        { squadId: ann, position: 1, displayPosition: '1', points: 1000, placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
        { squadId: bo, position: 2, displayPosition: '2', points: 800, placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
        { squadId: cy, position: 3, displayPosition: '3', points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 },
      ],
      contests: [contestRecord(contest.id, edition, {
        trophyTemplateId: templateId,
        trophySlotDefinitionIds: [slotDefinitionId],
        entryCount: 3,
        rankedEntryCount: 2,
        championshipCount: ContestResultCount.COUNTED,
        countedInCup: true,
        finishes: [
          { squadId: ann, outcome: ClosedYearFinishOutcome.PLACED, place: 1, tiedCount: 1, points: 1000 },
          { squadId: bo, outcome: ClosedYearFinishOutcome.PLACED, place: 2, tiedCount: 1, points: 800 },
          { squadId: cy, outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED },
        ],
      })],
    };

    await expect(years().close(key, CLOSED_AT, record, [])).resolves.toBe('closed');

    const written = await prisma.leagueChampionshipYear.findUniqueOrThrow({
      where: { leagueId_championshipYear: key },
      select: {
        closedAt: true,
        platformPointsProfileId: true,
        cupName: true,
        standings: { orderBy: { position: 'asc' }, select: { squadId: true, points: true, placeCounts: true, played: true } },
        contests: {
          select: {
            contestId: true, contestName: true, contestType: true, setupName: true, trophyTemplateId: true, sportLeagueId: true, sportLeagueName: true,
            sportLeagueSeasonId: true, seasonName: true, previousSeasonId: true, eventName: true, eventWeekNumber: true, soleSlotName: true,
            endedAt: true, settledAt: true, entryCount: true, rankedEntryCount: true, championshipCount: true, countedInCup: true,
            trophySlots: { select: { sportLeagueCompetitionSlotId: true } },
            finishes: { orderBy: [{ place: 'asc' }], select: { squadId: true, outcome: true, place: true, tiedCount: true, points: true } },
          },
        },
      },
    });
    // The championship's name is the league's as it read inside the close.
    expect(written).toMatchObject({ closedAt: CLOSED_AT, platformPointsProfileId: STANDARD_PROFILE.id, cupName: 'Closed Cup' });
    expect(written.standings).toEqual([
      { squadId: ann, points: 1000, placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: bo, points: 800, placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: cy, points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 },
    ]);
    const { finishes, trophySlotDefinitionIds, ...columns } = expectDefined(record.contests.at(0));
    expect(written.contests).toEqual([{
      ...columns,
      trophySlots: trophySlotDefinitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueCompetitionSlotId })),
      finishes: [
        { squadId: ann, outcome: 'PLACED', place: 1, tiedCount: 1, points: 1000 },
        { squadId: bo, outcome: 'PLACED', place: 2, tiedCount: 1, points: 800 },
        { squadId: cy, outcome: 'ENTERED_NOT_PLACED', place: null, tiedCount: null, points: null },
      ],
    }]);
    expect(finishes).toHaveLength(3);

    // Run twice (#2666, #3971): a year closed keeps its first close and its record.
    const before = await closedRowCounts(league.id);
    await expect(years().close(key, new Date('2026-03-01T12:00:00.000Z'), { ...record, standings: [], contests: [] }, [])).resolves.toBe('alreadyClosed');
    await expect(years().close(key, new Date('2026-03-01T12:00:00.000Z'), record, [])).resolves.toBe('alreadyClosed');
    expect(await closedRowCounts(league.id)).toEqual(before);
    expect(before).toEqual({ years: 1, standings: 3, contests: 1, trophySlots: 1, finishes: 3 });
  });

  it('writes nothing when the league\'s profiles are no longer the ones the record was scored on, so the frozen ids and the frozen points never disagree', async () => {
    const { league, key } = await seedLeague(1);
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: TOP_TEN_PROFILE.id } });

    await expect(years().close(key, CLOSED_AT, emptyYearRecord(), [])).resolves.toBe('profilesChanged');

    expect(await closedRowCounts(league.id)).toEqual({ years: 0, standings: 0, contests: 0, trophySlots: 0, finishes: 0 });
    await expect(years().close(key, CLOSED_AT, emptyYearRecord({ ...CLOSED_ON_DEFAULTS, platformPointsProfileId: TOP_TEN_PROFILE.id }), [])).resolves.toBe('closed');
  });

  it('refuses a finish whose outcome and place disagree, a standing without ten place counts, an event name beside a week number, and a trophy key with no setup name (database checks)', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(1);
    const [ann] = squadIds as [string];
    const contestId = await finalContest(league.id, 'Checked', [ann], []);
    const season = await seasonOf(contestId);

    await expect(years().close(key, CLOSED_AT, {
      ...emptyYearRecord(),
      standings: [{ squadId: ann, position: 1, displayPosition: '1', points: 0, placeCounts: [1, 0], played: 1 }],
    }, [])).rejects.toThrow(/league_championship_year_standings_place_counts_check/);
    await expect(years().close(key, CLOSED_AT, emptyYearRecord(), [])).resolves.toBe('closed');
    const row = await prisma.leagueChampionshipYearContest.create({
      data: { leagueChampionshipYearId: (await prisma.leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: key }, select: { id: true } })).id, ...withoutChildren(contestRecord(contestId, season)) },
      select: { id: true },
    });
    await expect(prisma.leagueChampionshipYearContestFinish.create({ data: { leagueChampionshipYearContestId: row.id, squadId: ann, outcome: 'PLACED' } }))
      .rejects.toThrow(/league_championship_year_contest_finishes_outcome_check/);
    await expect(prisma.leagueChampionshipYearContestFinish.create({ data: { leagueChampionshipYearContestId: row.id, squadId: ann, outcome: 'ENTERED_NOT_PLACED', place: 1, tiedCount: 1, points: 10 } }))
      .rejects.toThrow(/league_championship_year_contest_finishes_outcome_check/);
    await expect(prisma.leagueChampionshipYearContest.update({ where: { id: row.id }, data: { eventWeekNumber: 3 } }))
      .rejects.toThrow(/league_championship_year_contests_event_name_check/);
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: season.sportLeagueId, contestType: ContestType.TIERED });
    await expect(prisma.leagueChampionshipYearContest.update({ where: { id: row.id }, data: { trophyTemplateId: templateId, setupName: null } }))
      .rejects.toThrow(/league_championship_year_contests_trophy_setup_check/);
  });
});

function withoutChildren({ finishes: _finishes, trophySlotDefinitionIds: _slots, ...columns }: ClosedYearContestRecord) {
  return columns;
}

/** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job's close, as the job runs it. */
const closer = () => calledVia(new ChampionshipYearCloseService({
  years: new PrismaLeagueChampionshipYearRepository(getAppPrisma()),
  leagues: integrationAdapters().leagues,
  pointsProfiles: integrationAdapters().pointsProfiles,
  championshipProfiles: integrationAdapters().championshipProfiles,
  cupContests: integrationAdapters().championships,
  domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }),
  now: () => CLOSED_AT,
}), viaJobUnit);

describe('the year-end job\'s record (#3971)', () => {
  it('closes a year with each final contest as it stood: counted, its setup\'s name, each placed team\'s points under the league\'s profile, and a team that entered and was not ranked', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(3);
    const [ann, bo, cy] = squadIds as [string, string, string];
    const contestId = await finalContest(league.id, 'Masters Tiered', [ann, bo, cy], [ann, bo]);

    await expect(closer().closeJobYear(key)).resolves.toEqual({ changedCount: 1 });

    const rows = await prisma.leagueChampionshipYearContest.findMany({
      where: { leagueChampionshipYear: { leagueId: league.id } },
      select: { contestId: true, contestName: true, championshipCount: true, entryCount: true, rankedEntryCount: true, settledAt: true, finishes: { orderBy: { place: 'asc' }, select: { squadId: true, outcome: true, place: true, points: true } } },
    });
    expect(rows).toEqual([{
      contestId,
      contestName: 'Masters Tiered',
      championshipCount: 'COUNTED',
      entryCount: 3,
      rankedEntryCount: 2,
      settledAt: ENDED,
      finishes: [
        { squadId: ann, outcome: 'PLACED', place: 1, points: 1000 },
        { squadId: bo, outcome: 'PLACED', place: 2, points: 800 },
        { squadId: cy, outcome: 'ENTERED_NOT_PLACED', place: null, points: null },
      ],
    }]);
    expect(await prisma.leagueChampionshipYearStanding.findMany({
      where: { leagueChampionshipYear: { leagueId: league.id } }, orderBy: { position: 'asc' }, select: { squadId: true, points: true, placeCounts: true, played: true },
    })).toEqual([
      { squadId: ann, points: 1000, placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: bo, points: 800, placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: cy, points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 },
    ]);
  });

  it('leaves a closed year\'s record as the close wrote it when a contest\'s in-season finishes are rewritten afterwards, as a correction\'s Re-settle would, and when the contest and the championship are renamed', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(2);
    const [ann, bo] = squadIds as [string, string];
    const contestId = await finalContest(league.id, 'Corrected later', [ann, bo], [ann, bo]);
    await closer().closeJobYear(key);
    const closedRows = () => prisma.leagueChampionshipYearContestFinish.findMany({
      where: { yearContest: { contestId } }, orderBy: { place: 'asc' }, select: { squadId: true, place: true, points: true, createdAt: true },
    });
    const standings = () => prisma.leagueChampionshipYearStanding.findMany({ where: { leagueChampionshipYear: { leagueId: league.id } }, orderBy: { position: 'asc' }, select: { squadId: true, position: true, points: true } });
    const [before, standingsBefore] = [await closedRows(), await standings()];

    // The in-season writer swaps the two places; a rename follows too.
    await asWriteRouteCalls(new PrismaChampionshipRepository(getAppPrisma())).replaceContestFinishes(contestId, [bo, ann].map((squadId, index) => ({
      leagueId: league.id, championshipYear: YEAR, squadId, contestId, place: index + 1, tiedCount: 1, rankedEntryCount: 2,
    })));
    await prisma.contest.update({ where: { id: contestId }, data: { name: 'Renamed since' } });
    await prisma.league.update({ where: { id: league.id }, data: { cupName: 'Renamed Cup' } });
    // A second close of the closed year writes nothing either.
    await expect(closer().closeJobYear(key)).resolves.toEqual({ changedCount: 0 });

    expect(await closedRows()).toEqual(before);
    expect(before.map((row) => row.squadId)).toEqual([ann, bo]);
    expect(await standings()).toEqual(standingsBefore);
    expect(await prisma.leagueChampionshipYearContest.findMany({ where: { contestId }, select: { contestName: true } })).toEqual([{ contestName: 'Corrected later' }]);
    expect(await prisma.leagueChampionshipYear.findMany({ where: { leagueId: league.id }, select: { cupName: true } })).toEqual([{ cupName: 'Closed Cup' }]);
  });

  it('keeps the closed year\'s record of a contest when the contest row goes, the contest id cleared', async () => {
    const prisma = getPrisma();
    const { league, squadIds, key } = await seedLeague(1);
    const [ann] = squadIds as [string];
    const contestId = await finalContest(league.id, 'Gone later', [ann], [ann]);
    await closer().closeJobYear(key);

    await prisma.contestConfiguration.deleteMany({ where: { contestId } });
    await prisma.contestEntry.deleteMany({ where: { contestId } });
    await prisma.contest.delete({ where: { id: contestId } });

    expect(await prisma.leagueChampionshipYearContest.findMany({
      where: { leagueChampionshipYear: { leagueId: league.id } }, select: { contestId: true, contestName: true, finishes: { select: { squadId: true, place: true } } },
    })).toEqual([{ contestId: null, contestName: 'Gone later', finishes: [{ squadId: ann, place: 1 }] }]);
  });

  it('CLOSE_LEAGUE_CHAMPIONSHIP_YEAR closes a year of 2 contests and 2 teams and of 20 and 20 in the same statements, every contest and finish written with the close', async () => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const { league, squadIds, key } = await seedLeague(rows);
        for (let index = 0; index < rows; index += 1) {
          await finalContest(league.id, `Contest ${String(index + 1)}`, squadIds, squadIds.slice(0, rows - 1), new Date(ENDED.getTime() + index * 60_000));
        }
        return key;
      },
      call: async (key) => {
        await closer().closeJobYear(key);
        const contests = await getPrisma().leagueChampionshipYearContest.count({ where: { leagueChampionshipYear: { leagueId: key.leagueId } } });
        const finishes = await getPrisma().leagueChampionshipYearContestFinish.count({ where: { yearContest: { leagueChampionshipYear: { leagueId: key.leagueId } } } });
        return { contests, finishes };
      },
      // Every contest, and every team's finish in every one: rows squared.
      rowsShown: ({ contests, finishes }) => (finishes === contests * contests ? contests : 0),
    });
  });
});

describe('a team or a league the saved history names (#4017)', () => {
  /** Closes the league's year with `record`'s rows. */
  const closeWith = async (key: { leagueId: string; championshipYear: number }, record: Partial<LeagueChampionshipYearRecord>) => {
    await expect(years().close(key, CLOSED_AT, { ...emptyYearRecord(), ...record }, [])).resolves.toBe('closed');
  };
  /** The team inactive, asked to be deleted by a root admin through the real route. */
  const deleteTeam = async (leagueId: string, squadId: string) => {
    await getPrisma().squad.update({ where: { id: squadId }, data: { status: 'INACTIVE' } });
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    return getApp().inject({ method: 'DELETE', url: API_ROUTES.squads.detail(leagueId, squadId), headers: withoutJsonBodyHeaders(rootAdmin.headers) });
  };
  /** A crowned cup of the league's year whose one standing is the team's. */
  const crownWith = async (leagueId: string, squadId: string) => {
    const { sportLeagueId } = await seasonOf(await finalContest(leagueId, 'Cup contest', [], []));
    const cup = await cupRepo().ensure({ leagueId, championshipYear: YEAR, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, getPrisma()) });
    await expect(cupRepo().crown(cup.id, { crownedAt: CLOSED_AT, pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [{ cupId: cup.id, squadId, position: 1, displayPosition: '1', points: 0, wins: 0, podiums: 0, contestsCounted: 0, trophy: null }] }))
      .resolves.toMatchObject({ status: 'crowned' });
  };

  it.each([
    { row: 'a place in a closed year\'s standings', save: async (key: { leagueId: string; championshipYear: number }, squadId: string) => closeWith(key, { standings: [{ squadId, position: 1, displayPosition: '1', points: 0, placeCounts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 0 }] }) },
    {
      row: 'an entry with no place in a closed year\'s contest',
      save: async (key: { leagueId: string; championshipYear: number }, squadId: string) => {
        const contestId = await finalContest(key.leagueId, 'Entered only', [], []);
        await closeWith(key, { contests: [contestRecord(contestId, await seasonOf(contestId), { finishes: [{ squadId, outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED }] })] });
      },
    },
    { row: 'a place in a crowned cup', save: async (key: { leagueId: string; championshipYear: number }, squadId: string) => crownWith(key.leagueId, squadId) },
  ])('refuses to delete an inactive team whose only history is $row, with 400 SQUAD_DELETE_HAS_RESULTS, and deletes its neighbour with none', async ({ save }) => {
    const { league, squadIds, key } = await seedLeague(2);
    const [named, unnamed] = squadIds as [string, string];
    await save(key, named);

    const refused = await deleteTeam(league.id, named);
    const deleted = await deleteTeam(league.id, unnamed);

    expect([refused.statusCode, refused.json<{ error?: { code: string } }>().error?.code]).toEqual([400, 'SQUAD_DELETE_HAS_RESULTS']);
    expect(deleted.statusCode).toBe(200);
    expect((await getPrisma().squad.findMany({ where: { leagueId: league.id }, select: { id: true } })).map((squad) => squad.id)).toEqual([named]);
  });

  it('[leaves-others] deletes a league whole with its closed year and its crowned cup, leaving another league\'s of both', async () => {
    const withHistory = async () => {
      const { league, squadIds, key } = await seedLeague(1);
      const [team] = squadIds as [string];
      await crownWith(league.id, team);
      await finalContest(league.id, 'Closed with its league', [team], [team]);
      await expect(closer().closeJobYear(key)).resolves.toEqual({ changedCount: 1 });
      return league.id;
    };
    const rowsOf = async (leagueId: string) => ({ ...(await closedRowCounts(leagueId)), cups: await getPrisma().cup.count({ where: { leagueId } }), cupStandings: await getPrisma().cupStanding.count({ where: { cup: { leagueId } } }), squads: await getPrisma().squad.count({ where: { leagueId } }) });
    const [doomed, other] = [await withHistory(), await withHistory()];
    const before = await rowsOf(other);
    await getPrisma().league.update({ where: { id: doomed }, data: { status: 'INACTIVE' } });

    await expect(asWriteRouteCalls(integrationAdapters().leagues).deleteLeagueCascade(doomed)).resolves.toBe(true);

    expect(await rowsOf(doomed)).toEqual({ years: 0, standings: 0, contests: 0, trophySlots: 0, finishes: 0, cups: 0, cupStandings: 0, squads: 0 });
    expect(before).toMatchObject({ years: 1, standings: 1, cups: 1, cupStandings: 1, squads: 1 });
    expect(await rowsOf(other)).toEqual(before);
  });
});

describe('PrismaCupRepository.crown\'s record (#3971)', () => {
  /** A league's open Season Cup of the year with `contests` final contests the cup's record names. */
  async function seedCup(rows: number) {
    const prisma = getPrisma();
    const { league, squadIds } = await seedLeague(rows);
    const contestIds: string[] = [];
    for (let index = 0; index < rows; index += 1) contestIds.push(await finalContest(league.id, `Cup contest ${String(index + 1)}`, [], []));
    const { sportLeagueId } = await seasonOf(expectDefined(contestIds.at(0)));
    const cup = await cupRepo().ensure({ leagueId: league.id, championshipYear: YEAR, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) });
    const standings = squadIds.map((squadId, index) => ({
      cupId: cup.id, squadId, position: index + 1, displayPosition: String(index + 1), points: 1000 - index, wins: 0, podiums: 0, contestsCounted: rows, trophy: null,
    }));
    const contests = contestIds.map((contestId, index): CrownedCupContestRecord => ({
      contestId,
      contestName: `Cup contest ${String(index + 1)}`,
      contestType: ContestType.TIERED,
      firstEventStartsAt: new Date('2025-04-10T12:00:00.000Z'),
      endedAt: ENDED,
      rankedEntryCount: squadIds.length,
      finishes: squadIds.map((squadId, place) => ({ squadId, place: place + 1, tiedCount: 1, points: 1000 - place })),
    }));
    return { league, squadIds, cup, crowning: { crownedAt: CLOSED_AT, pointsProfileId: STANDARD_PROFILE.id, standings, contests } };
  }
  const cupRowCounts = async (cupId: string) => ({
    standings: await getPrisma().cupStanding.count({ where: { cupId } }),
    contests: await getPrisma().cupContest.count({ where: { cupId } }),
    points: await getPrisma().cupStandingContest.count({ where: { cupId } }),
  });

  it('writes with the crowning each contest the cup counted as it was named, and each squad\'s place and points in it; a contest nobody placed in has a row and no points; the parts of the cup\'s name are copied onto it; a second crowning writes nothing', async () => {
    const prisma = getPrisma();
    const { squadIds, cup, crowning } = await seedCup(2);
    const [ann, bo] = squadIds as [string, string];
    const [counted, washout] = crowning.contests as [CrownedCupContestRecord, CrownedCupContestRecord];
    const record = { ...crowning, contests: [counted, { ...washout, rankedEntryCount: 0, finishes: [] }] };

    await expect(cupRepo().crown(cup.id, record)).resolves.toMatchObject({ status: 'crowned' });

    expect(await prisma.cupContest.findMany({
      where: { cupId: cup.id },
      orderBy: { contestName: 'asc' },
      select: { contestId: true, contestName: true, contestType: true, firstEventStartsAt: true, endedAt: true, rankedEntryCount: true, standings: { orderBy: { place: 'asc' }, select: { place: true, tiedCount: true, points: true, standing: { select: { squadId: true } } } } },
    })).toEqual([
      {
        contestId: counted.contestId, contestName: 'Cup contest 1', contestType: 'TIERED', firstEventStartsAt: counted.firstEventStartsAt, endedAt: ENDED, rankedEntryCount: 2,
        standings: [{ place: 1, tiedCount: 1, points: 1000, standing: { squadId: ann } }, { place: 2, tiedCount: 1, points: 999, standing: { squadId: bo } }],
      },
      { contestId: washout.contestId, contestName: 'Cup contest 2', contestType: 'TIERED', firstEventStartsAt: washout.firstEventStartsAt, endedAt: ENDED, rankedEntryCount: 0, standings: [] },
    ]);

    // The parts of the cup's name are copied onto it with the move, and a later rename of its
    // sports league changes none of them.
    const named = { crownedChampionshipYear: true, crownedSportLeagueName: true, crownedNameKind: true, crownedProperName: true } as const;
    const source = await prisma.cup.findUniqueOrThrow({
      where: { id: cup.id },
      select: { sportLeagueId: true, sportLeague: { select: { name: true } }, cupDefinition: { select: { nameKind: true, properName: true } } },
    });
    const copied = { crownedChampionshipYear: YEAR, crownedSportLeagueName: source.sportLeague.name, crownedNameKind: source.cupDefinition.nameKind, crownedProperName: source.cupDefinition.properName };
    expect(await prisma.cup.findUniqueOrThrow({ where: { id: cup.id }, select: named })).toEqual(copied);
    await prisma.sportLeague.update({ where: { id: source.sportLeagueId }, data: { name: `${source.sportLeague.name} renamed` } });
    try {
      expect(await prisma.cup.findUniqueOrThrow({ where: { id: cup.id }, select: named })).toEqual(copied);
    } finally {
      await prisma.sportLeague.update({ where: { id: source.sportLeagueId }, data: { name: source.sportLeague.name } });
    }
    // An open cup holds none of them, and the database refuses a crowned cup without them.
    await expect(prisma.cup.update({ where: { id: cup.id }, data: { crownedSportLeagueName: null } })).rejects.toThrow(/cups_crowned_check/);

    const before = await cupRowCounts(cup.id);
    await expect(cupRepo().crown(cup.id, record)).resolves.toEqual({ status: 'notCrowned' });
    expect(await cupRowCounts(cup.id)).toEqual(before);
    expect(before).toEqual({ standings: 2, contests: 2, points: 2 });
  });

  it('writes nothing when the record names a squad with no standing: the crowning is refused whole', async () => {
    const { squadIds, cup, crowning } = await seedCup(2);

    await expect(cupRepo().crown(cup.id, { ...crowning, standings: crowning.standings.filter((standing) => standing.squadId !== squadIds.at(1)) }))
      .rejects.toThrow(/without a standing or a contest row/);

    expect(await cupRowCounts(cup.id)).toEqual({ standings: 0, contests: 0, points: 0 });
    expect(await getPrisma().cup.findUniqueOrThrow({ where: { id: cup.id }, select: { status: true, crownedChampionshipYear: true, crownedSportLeagueName: true, crownedNameKind: true } }))
      .toEqual({ status: 'OPEN', crownedChampionshipYear: null, crownedSportLeagueName: null, crownedNameKind: null });
  });

  it('crowns a cup of 2 contests and 2 teams and of 20 and 20 in the same statements, every contest and every team\'s points in each written with the crowning', async () => {
    await expectSameStatementCount({
      seed: seedCup,
      call: async ({ cup, crowning }) => {
        await cupRepo().crown(cup.id, crowning);
        return cupRowCounts(cup.id);
      },
      rowsShown: ({ contests, points }) => (points === contests * contests ? contests : 0),
    });
  });
});

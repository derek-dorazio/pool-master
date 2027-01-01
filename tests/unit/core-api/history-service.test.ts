/**
 * League history (#837): a championship year's final contests, and a squad's counted and entered
 * ones, whose counted lists must hold exactly what the finish matrix counts, in an open year and a
 * closed one (#3971); the All years summary; and one squad's year (#872).
 */
import type { HistoryContest, YearCloseContest } from '@poolmaster/shared/db';
import {
  ContestResultCount,
  RecordType,
  CupName,
  CupStatus,
  CupTrophy,
  PlanFeature,
  SummaryTile,
  ContestType,
  TemplateCoverageMode,
  TeamIconKey,
  TrophyKind,
  type SettledContestSquadFinish,
  type Squad,
  withPodium,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { squadChampionshipYearOf, type ChampionshipStandingView, type ChampionshipYearSummaryView, type ChampionshipYearView } from '../../../packages/core-api/src/modules/championship/championship-views';
import type { ClosedSquadYears } from '../../../packages/core-api/src/modules/championship/closed-championship-reader';
import type { OpenYears } from '../../../packages/core-api/src/modules/championship/open-championship-reader';
import type { CrownedCupStandingsView, CupChampionsView, CupPlaceView, SquadCupView } from '../../../packages/core-api/src/modules/cups/cup-views';
import { ClosedHistoryReader, type ClosedHistoryReaderDeps } from '../../../packages/core-api/src/modules/history/closed-history-reader';
import { OpenHistoryReader, type OpenHistoryReaderDeps } from '../../../packages/core-api/src/modules/history/open-history-reader';
import { HistoryService, type HistoryServiceDeps } from '../../../packages/core-api/src/modules/history/service';
import { InMemoryChampionship, buildHistoryContest, type InMemoryFinalContest } from '../../support/in-memory-championship';
import { InMemoryClosedYears, closeInMemoryYear } from '../../support/in-memory-closed-years';
import { fakeLeagueRepo, fakeSquadRepo } from '../../support/repo-fakes';
import { buildLeague } from '../../factories';
import { CUP_CONTESTS_PROFILE, STANDARD_PROFILE, scoringOn } from '../../support/points-profiles';
import type { ChampionshipScoring } from '../../../packages/core-api/src/modules/championship/open-championship-reader';
import { withTypeDefinition } from '../../support/contest-type-definitions';

/** The history service's clock: only where League Home's recently final window opens. */
const HISTORY_NOW = new Date('2026-04-10T12:00:00.000Z');

const LEAGUE = 'league-1';
const EVERY_FEATURE = new Set(Object.values(PlanFeature));

function squad(id: string, name: string, leagueId = LEAGUE): Squad {
  return {
    id,
    leagueId,
    createdBy: 'user-1',
    name,
    iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    status: SquadStatus.ACTIVE,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}

const EAGLES = squad('eagles', 'Eagles');
const BIRDIES = squad('birdies', 'Birdies');
const BOGEYS = squad('bogeys', 'Bogeys');
const SQUADS = [EAGLES, BIRDIES, BOGEYS];

/** A league with no cup. */
const noCups = () => ({
  listCrownedStandings: jest.fn().mockResolvedValue([]),
  listCupChampions: jest.fn().mockResolvedValue([]),
  listSquadCups: jest.fn().mockResolvedValue([]),
  listSquadCupsOfClosedYear: jest.fn().mockResolvedValue([]),
  listSquadCupsOfYear: jest.fn().mockResolvedValue([]),
});

/** A league whose championship has no year. */
const noChampionship = () => ({
  getClosedSquadYear: jest.fn().mockResolvedValue(null),
  getOpenYear: jest.fn((openYear: OpenYears, year: number) => Promise.resolve<ChampionshipYearView>({ leagueId: openYear.leagueId, year, cupName: openYear.cupName, isOver: false, contestsCounted: 0, contestsToGo: 0, standings: [], tiles: [] })),
  getSquadYears: jest.fn().mockReturnValue([]),
  getYear: jest.fn(),
  listClosedSquadYears: jest.fn().mockResolvedValue({ years: [], playedYears: new Set() }),
  listClosedYears: jest.fn().mockResolvedValue({ closedYears: [], years: [] }),
  listOpenYears: jest.fn().mockReturnValue([]),
  loadOpenYear: jest.fn().mockResolvedValue(openYearsOn([])),
  loadOpenYears: jest.fn().mockResolvedValue(openYearsOn([])),
});

/** What a history page reads of the league's open years, with the finishes given. */
const openYearsOn = (finishes: readonly SettledContestSquadFinish[]): OpenYears => ({ leagueId: LEAGUE, cupName: 'Derek\'s Pool Cup', leagueSquads: SQUADS, ...scoringOn(), finishes });

/** The history service over the closed and open readers the app gives it, on the fakes named. */
function historyOver({ closedYears, finishes, leagues, readScoring = jest.fn(), ...deps }: Omit<HistoryServiceDeps, 'closed' | 'open' | 'now'> & { finishes: InMemoryChampionship } & Pick<OpenHistoryReaderDeps, 'leagues'> & Partial<OpenHistoryReaderDeps['championship']> & ClosedHistoryReaderDeps) {
  return new HistoryService({
    ...deps,
    leagues,
    closed: new ClosedHistoryReader({ closedYears }),
    open: new OpenHistoryReader({ finishes, contests: finishes.contests, seasons: finishes.seasons, trophies: finishes.trophies, leagues, championship: { readScoring } }),
    now: () => HISTORY_NOW,
  });
}

function build({ hallOfLameVisible = true, scoring = scoringOn() }: { hallOfLameVisible?: boolean; scoring?: ChampionshipScoring } = {}) {
  const finishes = new InMemoryChampionship();
  const closedYears = new InMemoryClosedYears();
  const readScoring = jest.fn().mockResolvedValue(scoring);
  const leagues = fakeLeagueRepo({ findById: jest.fn().mockResolvedValue(buildLeague({ id: LEAGUE, hallOfLameVisible })) });
  const squads = fakeSquadRepo({
    findById: jest.fn((id: string) => Promise.resolve([...SQUADS, squad('elsewhere', 'Elsewhere', 'league-2')].find((row) => row.id === id) ?? null)),
    findAllOfLeague: jest.fn().mockResolvedValue(SQUADS),
  });
  /** The years the championship says are closed: the ones the test closed. */
  const listClosedYears = jest.fn(async () => ({ closedYears: await closedYears.findYearNumbers(LEAGUE), years: [] as ChampionshipYearSummaryView[] }));
  const loadOpenYear = jest.fn(async (_leagueId: string, year: number) => ({ ...openYearsOn(finishes.finishes.filter((row) => row.championshipYear === year)), ...scoring }));
  const listClosedSquadYears = jest.fn(async () => {
    const years = await closedYears.findYearNumbers(LEAGUE);
    return { years: years.map((year) => ({ year, isOver: true, championship: null })), playedYears: new Set(years) };
  });
  const service = historyOver({
    finishes,
    leagues,
    squads,
    readScoring,
    championship: { ...noChampionship(), listClosedYears, listClosedSquadYears, loadOpenYear },
    cups: noCups(),
    closedYears,
  });
  const contest = (id: string, completedAt: string | null, overrides: Partial<InMemoryFinalContest> = {}) => {
    finishes.finalContests.push({
      leagueId: LEAGUE,
      contest: withTypeDefinition({
        id,
        name: id,
        contestType: ContestType.TIERED,
        sportLeagueName: 'PGA Tour',
        completedAt: completedAt === null ? null : new Date(completedAt),
        championshipYear: completedAt === null ? 2026 : new Date(completedAt).getUTCFullYear(),
        ...overrides,
      }),
    });
  };
  /** One squad's stored finish: [squadId, place, tiedCount]. */
  const finish = (contestId: string, year: number, rows: Array<[string, number, number]>, settledAt = new Date(`${year}-06-01T00:00:00.000Z`)) => {
    if (!finishes.contestSettledAt.has(contestId)) finishes.contestSettledAt.set(contestId, settledAt);
    finishes.finishes.push(...rows.map(([squadId, place, tiedCount]): SettledContestSquadFinish => ({
      leagueId: LEAGUE,
      championshipYear: year,
      squadId,
      contestId,
      place,
      tiedCount,
      rankedEntryCount: 6,
      settledAt,
    })));
  };
  /** One contest the trophies and records are worked out from: [squadId, place] a squad. */
  const past = (id: string, year: number, places: Array<[string, number]>, overrides: Partial<HistoryContest> = {}) => {
    finishes.historyContests.push({ leagueId: LEAGUE, contest: buildHistoryContest(id, year, places, { rankedEntryCount: places.length === 0 ? 0 : 6, ...overrides }) });
  };
  /** Closes the year on the finishes it holds, each contest as `contests` describes it. */
  const close = (championshipYear: number, contests: Readonly<Record<string, Partial<YearCloseContest>>> = {}) =>
    closeInMemoryYear(closedYears, finishes, { leagueId: LEAGUE, championshipYear }, { squads: SQUADS, contests });
  return { close, contest, finish, finishes, leagues, past, readScoring, service, squads };
}

describe('HistoryService (#837)', () => {
  it('ranks the record book with each holder\'s squad, the year and the contest won, holders in name order', async () => {
    const { past, service } = build();
    past('masters', 2025, [['eagles', 1], ['bogeys', 1], ['birdies', 3]], { trophy: null });

    const records = await service.getRecords(LEAGUE);

    const biggest = records.find((row) => row.type === RecordType.BIGGEST_FIELD_WON);
    expect(biggest?.best.holders.map((holder) => [holder.squad.name, holder.year, holder.contest?.name])).toEqual([
      ['Bogeys', 2025, 'masters'],
      ['Eagles', 2025, 'masters'],
    ]);
    expect(records.map((row) => row.type)).toEqual([
      RecordType.MOST_WINS_IN_A_YEAR,
      RecordType.MOST_WINS_ALL_TIME,
      RecordType.LONGEST_PODIUM_RUN,
      RecordType.BIGGEST_FIELD_WON,
      RecordType.MOST_LAST_PLACES,
      RecordType.LONGEST_DROUGHT,
    ]);
  });

  it('names each perpetual trophy plate\'s winners as squads, in name order, by its Season', async () => {
    const { past, service } = build();
    past('masters-2024', 2024, [['eagles', 1], ['bogeys', 1]]);
    past('masters-2025', 2025, [['birdies', 1], ['eagles', 2]]);

    const trophies = await service.getPerpetualTrophies(LEAGUE);

    expect(trophies.map((trophy) => [trophy.name, trophy.plates.map((plate) => [plate.seasonName, plate.winners.map((winner) => winner.name)])])).toEqual([
      ['Masters Tiered', [['2025', ['Birdies']], ['2024', ['Bogeys', 'Eagles']]]],
    ]);
  });

  it('puts a closed year\'s plate and an open year\'s on one trophy, records and recurring contests too, each contest read once', async () => {
    const { close, finish, past, service } = build();
    const setup = buildHistoryContest('masters', 2025).trophy;
    finish('masters-2025', 2025, [['eagles', 1, 1], ['birdies', 2, 1]]);
    // Still in the in-season rows, as a contest is after its year closes: only its saved row is read.
    past('masters-2025', 2025, [['bogeys', 1]]);
    close(2025, { 'masters-2025': {
      name: 'Masters Pick 6',
      template: { id: 'masters-tiered', name: 'Tiered', coverageMode: TemplateCoverageMode.ONE_SLOT },
      slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
    } });
    past('masters-2026', 2026, [['eagles', 1]], { trophy: setup });

    const [trophies, records, allTime] = await Promise.all([
      service.getPerpetualTrophies(LEAGUE),
      service.getRecords(LEAGUE),
      service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE),
    ]);
    const recurring = allTime.recurringContests.sportLeagues;

    expect(trophies.map((trophy) => [trophy.name, trophy.plates.map((plate) => [plate.seasonName, plate.winners.map((winner) => winner.name)])])).toEqual([
      ['Masters Tiered', [['2026', ['Eagles']], ['2025', ['Eagles']]]],
    ]);
    const repeat = records.find((row) => row.type === RecordType.REPEAT_WINNER);
    expect([repeat?.best.value, repeat?.best.holders.map((holder) => [holder.squad.name, holder.year, holder.contest?.contestId])]).toEqual([2, [['Eagles', 2026, 'masters-2026']]]);
    expect(records.find((row) => row.type === RecordType.MOST_WINS_ALL_TIME)?.best).toMatchObject({ value: 2, holders: [{ squad: { name: 'Eagles' } }] });
    expect(recurring[0]?.recurringContests[0]?.seasons.map((season) => [season.seasonName, season.finishes.map((row) => [row.contestId, row.place])])).toEqual([
      ['2026', [['masters-2026', 1]]],
      ['2025', [['masters-2025', 1]]],
    ]);
  });

  it('keeps every record and recurring contest as it was when a year closes, with two contests on one event settled at the same moment', async () => {
    const { close, finish, past, service } = build();
    const setup = buildHistoryContest('masters', 2025).trophy;
    past('masters-2024', 2024, [['eagles', 1]], { trophy: setup });
    // The two Masters contests sort one way by their ids and the other by their saved rows'.
    const played = [
      { id: 'opener', place: 2, settledAt: '2025-01-10T00:00:00.000Z', trophy: null },
      { id: 'second', place: 3, settledAt: '2025-02-10T00:00:00.000Z', trophy: null },
      { id: 'm1z', name: 'Masters Budget', place: 4, settledAt: '2025-04-14T00:00:00.000Z', trophy: setup },
      { id: 'm2a', name: 'Masters Tiered', place: 1, settledAt: '2025-04-14T00:00:00.000Z', trophy: setup },
      { id: 'after', place: 2, settledAt: '2025-06-10T00:00:00.000Z', trophy: null },
    ].map(({ settledAt, name, ...contest }) => ({ ...contest, name: name ?? contest.id, settledAt: new Date(settledAt) }));
    for (const { id, name, place, settledAt, trophy } of played) {
      past(id, 2025, [['eagles', place]], { name, settledAt, completedAt: settledAt, trophy, previousSeasonId: 'season-2024' });
      finish(id, 2025, [['eagles', place, 1]], settledAt);
    }
    const book = async () => ({
      records: (await service.getRecords(LEAGUE)).map((row) => [row.type, row.best.value, row.best.holders.map((holder) => [holder.squad.name, holder.year, holder.contest?.name])]),
      recurring: (await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE)).recurringContests.sportLeagues.flatMap((league) => league.recurringContests.map((contest) => contest.seasons.map((season) => season.finishes.map((row) => row.contestId)))),
    });

    const open = await book();
    close(2025, Object.fromEntries(played.map(({ id, name, trophy }) => [id, {
      name,
      previousSeasonId: 'season-2024',
      ...(trophy !== null && {
        template: { id: 'masters-tiered', name: 'Tiered', coverageMode: TemplateCoverageMode.ONE_SLOT },
        slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
      }),
    }])));

    expect(await book()).toEqual(open);
    expect(open.records).toEqual(expect.arrayContaining([
      // 1st in 2024, 2nd, 3rd, then 4th on the Budget contest before 1st on the Tiered one: a run of three, never of four.
      [RecordType.LONGEST_PODIUM_RUN, 3, [['Eagles', 2025, undefined]]],
      [RecordType.LONGEST_DROUGHT, 3, [['Eagles', 2025, undefined]]],
      [RecordType.REPEAT_WINNER, 2, [['Eagles', 2025, 'Masters Tiered']]],
    ]));
    expect(open.recurring).toEqual([[['m2a', 'm1z'], ['masters-2024']]]);
  });

  it('puts on a squad\'s history every perpetual trophy plate its name is on, newest Season first, and none it did not win', async () => {
    const { past, service } = build();
    past('masters-2023', 2023, [['eagles', 1]]);
    past('masters-2024', 2024, [['birdies', 1], ['eagles', 2]]);
    past('masters-2025', 2025, [['eagles', 1], ['bogeys', 1]]);

    const history = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(history.trophyCase.plates.map(({ trophy, plate }) => [trophy.name, plate.seasonName])).toEqual([
      ['Masters Tiered', '2025'],
      ['Masters Tiered', '2023'],
    ]);
  });

  it('shows a team the same plates and recurring contests whether or not the league has the record book, which holds every place they need', async () => {
    const { close, finish, past, service } = build();
    finish('masters-2025', 2025, [['eagles', 2, 2], ['bogeys', 2, 2], ['birdies', 1, 1]]);
    close(2025, { 'masters-2025': {
      template: { id: 'masters-tiered', name: 'Tiered', coverageMode: TemplateCoverageMode.ONE_SLOT },
      slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
    } });
    const { trophy } = buildHistoryContest('masters', 2026);
    past('masters-2026', 2026, [['eagles', 1], ['bogeys', 1]], { trophy });
    past('masters-2027', 2027, [['birdies', 1]], { trophy });
    past('weekly-2027', 2027, [['eagles', 1]], { trophy: null });

    const withRecords = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);
    const without = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', new Set([...EVERY_FEATURE].filter((feature) => feature !== PlanFeature.RECORD_BOOK)));

    expect(withRecords.trophyCase.plates.map(({ plate }) => [plate.seasonName, plate.winners.map((winner) => winner.name)])).toEqual([['2026', ['Bogeys', 'Eagles']]]);
    expect([withRecords.records.held.length > 0, without.records.lockedBy]).toEqual([true, PlanFeature.RECORD_BOOK]);
    expect([withRecords.trophyCase, withRecords.recurringContests]).toEqual([without.trophyCase, without.recurringContests]);
  });

  it('gives a team its place in a recurring contest each Season the league ran it, shared places marked tied and a Season it sat out with no finish', async () => {
    const { past, service } = build();
    past('masters-2024', 2024, [['eagles', 2], ['bogeys', 2], ['birdies', 1]]);
    past('masters-2025', 2025, [['birdies', 1]]);
    past('masters-2026', 2026, [['eagles', 1], ['birdies', 3]]);

    const history = (await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE)).recurringContests.sportLeagues;

    expect(history.map((league) => [league.sportLeagueName, league.recurringContests.map((recurring) => [recurring.name, recurring.seasons.map((season) => [season.seasonName, season.finishes.map((row) => [row.contestId, row.place, row.tied, row.rankedEntryCount])])])])).toEqual([
      ['PGA Tour', [['Masters Tiered', [
        ['2026', [['masters-2026', 1, false, 6]]],
        ['2025', []],
        ['2024', [['masters-2024', 2, true, 6]]],
      ]]]],
    ]);
  });

  it('lists a recurring contest under its own sport league, keyed by its template and slots, and leaves out one nobody has finished', async () => {
    const { past, service } = build();
    past('masters-2025', 2025, [['eagles', 1]]);
    past('memorial-2025', 2025, [], { trophy: { key: { templateId: 'masters-tiered', slotDefinitionIds: ['memorial'] }, setupName: 'Tiered', soleSlotName: 'Memorial', event: null } });
    past('super-bowl-2025', 2025, [['birdies', 1]], { sportLeagueId: 'nfl', sportLeagueName: 'NFL', trophy: { key: { templateId: 'nfl-bracket', slotDefinitionIds: [] }, setupName: 'Bracket', soleSlotName: null, event: null } });

    const history = (await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE)).recurringContests.sportLeagues;

    expect(history.map((league) => [league.sportLeagueId, league.recurringContests.map((recurring) => [recurring.templateId, recurring.slotDefinitionIds, recurring.seasons.map((season) => season.finishes.length)])])).toEqual([
      ['nfl', [['nfl-bracket', [], [0]]]],
      ['pga', [['masters-tiered', ['masters'], [1]]]],
    ]);
  });

  it('ranks the repeat winner from the perpetual trophies, naming the last year\'s contest of the run', async () => {
    const { past, service } = build();
    for (const year of [2024, 2025]) past(`masters-${String(year)}`, year, [['eagles', 1], ['birdies', 2]], { name: `Masters Pick 6 ${String(year)}` });

    const records = await service.getRecords(LEAGUE);

    const repeat = records.find((row) => row.type === RecordType.REPEAT_WINNER);
    expect([repeat?.best.value, repeat?.best.holders.map((holder) => [holder.squad.name, holder.year, holder.contest?.name])]).toEqual([
      2, [['Eagles', 2025, 'Masters Pick 6 2025']],
    ]);
  });

  it('leaves the Hall of Lame out of the record book of a league that hides it', async () => {
    const { past, service } = build({ hallOfLameVisible: false });
    past('masters', 2025, [['eagles', 1], ['birdies', 2], ['bogeys', 4]], { trophy: null });

    const records = await service.getRecords(LEAGUE);

    expect(records.map((row) => row.type)).toEqual([
      RecordType.MOST_WINS_IN_A_YEAR,
      RecordType.MOST_WINS_ALL_TIME,
      RecordType.LONGEST_PODIUM_RUN,
      RecordType.BIGGEST_FIELD_WON,
    ]);
  });

  it('lists every contest that went final in the year newest first, counted or without a result, with co-winners in name order and the entries ranked', async () => {
    const { contest, finish, service } = build();
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 2], ['birdies', 1, 2], ['bogeys', 3, 1]]);
    contest('open', '2026-07-20T22:00:00.000Z');
    finish('open', 2026, [['bogeys', 1, 1]]);
    contest('rained-out', '2026-08-02T22:00:00.000Z');
    contest('last-year', '2025-11-01T22:00:00.000Z');

    const contests = await service.listYearContests(LEAGUE, 2026);

    expect(contests.map((row) => [row.contestId, row.count, row.winners.map((winner) => winner.name), row.rankedEntryCount, row.squadFinish])).toEqual([
      ['rained-out', ContestResultCount.NO_RESULT, [], 0, null],
      ['open', ContestResultCount.COUNTED, ['Bogeys'], 6, null],
      ['masters', ContestResultCount.COUNTED, ['Birdies', 'Eagles'], 6, null],
    ]);
  });

  it('lists a final squares contest as not in the Championship with its entry count and no winners or places, for a team that entered it too, and never among counted ones', async () => {
    const { contest, finishes, service } = build();
    contest('squares', '2026-02-09T04:00:00.000Z', { contestType: ContestType.SQUARES });
    finishes.entrySquads.push(
      { contestId: 'squares', squadId: 'eagles' },
      { contestId: 'squares', squadId: 'eagles' },
      { contestId: 'squares', squadId: 'birdies' },
    );

    const listed = await service.listYearContests(LEAGUE, 2026);
    const eagles = await service.listSquadEnteredContests(LEAGUE, 'eagles', 2026);

    expect(listed.map((row) => [row.contestId, row.count, row.winners, row.rankedEntryCount, row.squadFinish]))
      .toEqual([['squares', ContestResultCount.NOT_IN_CHAMPIONSHIP, [], 3, null]]);
    expect(eagles).toEqual(listed);
    await expect(service.listSquadEnteredContests(LEAGUE, 'bogeys', 2026)).resolves.toEqual([]);
    // A team's counted contests are the matrix's, and squares is never in it.
    await expect(service.listSquadCountedContests(LEAGUE, 'eagles', 2026, null)).resolves.toEqual([]);
  });

  it('lists the contests a team has an entry in, placed or not, each with its own finish, and none for a team without one', async () => {
    const { contest, finish, finishes, service } = build();
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 1]]);
    contest('open', '2026-06-15T22:00:00.000Z');
    finish('open', 2026, [['eagles', 1, 1]]);
    finishes.entrySquads.push({ contestId: 'masters', squadId: 'eagles' }, { contestId: 'masters', squadId: 'birdies' }, { contestId: 'open', squadId: 'eagles' });

    const entered = async (squadId: string) => (await service.listSquadEnteredContests(LEAGUE, squadId, 2026)).map((row) => [row.contestId, row.squadFinish?.place ?? null]);

    expect(await entered('eagles')).toEqual([['open', 1], ['masters', 1]]);
    expect(await entered('birdies')).toEqual([['masters', null]]);
    expect(await entered('bogeys')).toEqual([]);
    // A lineup contest lists with the six entries its finishes say were ranked, never a count of its entries.
    expect((await service.listSquadEnteredContests(LEAGUE, 'eagles', 2026)).map((row) => row.rankedEntryCount)).toEqual([6, 6]);
  });

  it('names a year\'s finished contests newest first and level ones by name, squares by its whole field and the rest by the entries ranked, reading no squad, league or profile for winners it does not answer', async () => {
    const { contest, finish, finishes, leagues, readScoring, service, squads } = build();
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 1]]);
    contest('squares', '2026-04-13T22:00:00.000Z', { contestType: ContestType.SQUARES });
    finishes.entrySquads.push({ contestId: 'squares', squadId: 'eagles' }, { contestId: 'squares', squadId: 'birdies' });
    contest('rained-out', '2026-08-02T22:00:00.000Z');
    contest('last-year', '2025-11-01T22:00:00.000Z');

    const contests = await service.listYearFinishedContests(LEAGUE, 2026);

    expect(contests.map((row) => [row.contestId, row.rankedEntryCount])).toEqual([['rained-out', 0], ['masters', 6], ['squares', 2]]);
    expect(contests[1]).toEqual({
      id: 'masters', contestId: 'masters', name: 'masters', contestType: ContestType.TIERED, sportLeagueName: 'PGA Tour', completedAt: new Date('2026-04-13T22:00:00.000Z'), rankedEntryCount: 6,
    });
    expect(squads.findAllOfLeague).not.toHaveBeenCalled();
    expect(leagues.findById).not.toHaveBeenCalled();
    expect(readScoring).not.toHaveBeenCalled();
  });

  it('lists a contest under its championship year however late it went final, so a 2025 Super Bowl pool settled in February 2026 is in 2025 and the drill-through matches the board (#2021)', async () => {
    const { contest, finish, service } = build();
    contest('super-bowl', '2026-02-09T04:00:00.000Z', { championshipYear: 2025 });
    finish('super-bowl', 2025, [['eagles', 1, 1]], new Date('2026-02-09T04:30:00.000Z'));
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['birdies', 1, 1]]);

    expect((await service.listYearContests(LEAGUE, 2025)).map((row) => [row.contestId, row.winners.map((winner) => winner.name)])).toEqual([['super-bowl', ['Eagles']]]);
    expect((await service.listYearContests(LEAGUE, 2026)).map((row) => row.contestId)).toEqual(['masters']);
  });

  it('lists the contests gone final in the last three days by the service\'s clock, whatever year each counts in, newest first, each with the viewer\'s team\'s finish (#3135)', async () => {
    const { contest, finish, service } = build();
    // HISTORY_NOW is 2026-04-10 12:00: the window opens 2026-04-07 12:00.
    contest('bowl', '2026-04-08T03:00:00.000Z', { championshipYear: 2025 });
    finish('bowl', 2025, [['eagles', 1, 1]], new Date('2026-04-08T04:00:00.000Z'));
    contest('masters', '2026-04-09T22:00:00.000Z');
    finish('masters', 2026, [['bogeys', 1, 1], ['eagles', 2, 1]], new Date('2026-04-09T23:00:00.000Z'));
    contest('too-old', '2026-04-07T11:00:00.000Z');
    finish('too-old', 2026, [['eagles', 1, 1]], new Date('2026-04-07T11:30:00.000Z'));

    const recent = await service.listRecentlyFinal(LEAGUE, 'eagles');

    expect(recent.map((row) => [row.contestId, row.squadFinish?.place])).toEqual([['masters', 2], ['bowl', 1]]);
  });

  it('lists no recent finals and scores nothing when nothing went final in the window', async () => {
    const { contest, finish, readScoring, service } = build();
    contest('too-old', '2026-03-01T11:00:00.000Z');
    finish('too-old', 2026, [['eagles', 1, 1]], new Date('2026-03-01T11:30:00.000Z'));

    await expect(service.listRecentlyFinal(LEAGUE, null)).resolves.toEqual([]);
    expect(readScoring).not.toHaveBeenCalled();
  });

  it('lists recent finals of a year that has closed since beside the open year\'s, each once', async () => {
    const { close, contest, finish, service } = build();
    contest('bowl', '2026-04-08T03:00:00.000Z', { championshipYear: 2025 });
    finish('bowl', 2025, [['eagles', 1, 1]], new Date('2026-04-08T04:00:00.000Z'));
    close(2025);
    contest('masters', '2026-04-09T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 2, 1]], new Date('2026-04-09T23:00:00.000Z'));

    const recent = await service.listRecentlyFinal(LEAGUE, 'eagles');

    expect(recent.map((row) => [row.contestId, row.squadFinish?.place])).toEqual([['masters', 2], ['bowl', 1]]);
  });

  describe('a team\'s latest past contests (#3135)', () => {
    function entered(context: ReturnType<typeof build>, id: string, completedAt: string, championshipYear: number, squadId = 'eagles') {
      context.contest(id, completedAt, { championshipYear });
      context.finish(id, championshipYear, [[squadId, 1, 1]]);
      context.finishes.entrySquads.push({ contestId: id, squadId });
      context.finishes.contestSettledAt.set(id, new Date(completedAt));
    }

    it('lists the newest three contests the team entered in the newest year, newest first, and says All shows more', async () => {
      const context = build();
      entered(context, 'a-new-year', '2026-01-01T00:00:00.000Z', 2026);
      entered(context, 'jan', '2026-01-10T00:00:00.000Z', 2026);
      entered(context, 'feb', '2026-02-10T00:00:00.000Z', 2026);
      entered(context, 'mar', '2026-03-10T00:00:00.000Z', 2026);
      entered(context, 'apr', '2026-04-10T00:00:00.000Z', 2026);
      entered(context, 'not-ours', '2026-04-11T00:00:00.000Z', 2026, 'birdies');

      const latest = await context.service.listSquadLatestContests(LEAGUE, 'eagles');

      expect(latest.contests.map((row) => row.contestId)).toEqual(['apr', 'mar', 'feb']);
      expect(latest.hasMore).toBe(true);
    });

    it('runs back into the year before when the newest year holds fewer than three of the team\'s contests', async () => {
      const context = build();
      entered(context, 'old-1', '2025-05-10T00:00:00.000Z', 2025);
      entered(context, 'old-2', '2025-09-10T00:00:00.000Z', 2025);
      entered(context, 'old-3', '2025-11-10T00:00:00.000Z', 2025);
      entered(context, 'new', '2026-01-10T00:00:00.000Z', 2026);

      const latest = await context.service.listSquadLatestContests(LEAGUE, 'eagles');

      expect(latest.contests.map((row) => row.contestId)).toEqual(['new', 'old-3', 'old-2']);
      expect(latest.hasMore).toBe(true);
    });

    it('lists every contest and says All shows nothing more when the league has one year with at most three', async () => {
      const context = build();
      entered(context, 'jan', '2026-01-10T00:00:00.000Z', 2026);
      entered(context, 'feb', '2026-02-10T00:00:00.000Z', 2026);

      await expect(context.service.listSquadLatestContests(LEAGUE, 'eagles')).resolves.toMatchObject({ hasMore: false });
    });

    it('runs back from the open year into a closed one, each year read from its own side', async () => {
      const context = build();
      entered(context, 'old-1', '2025-05-10T00:00:00.000Z', 2025);
      entered(context, 'old-2', '2025-09-10T00:00:00.000Z', 2025);
      context.close(2025, {
        'old-1': { endedAt: new Date('2025-05-10T00:00:00.000Z') },
        'old-2': { endedAt: new Date('2025-09-10T00:00:00.000Z') },
      });
      entered(context, 'new', '2026-01-10T00:00:00.000Z', 2026);

      const latest = await context.service.listSquadLatestContests(LEAGUE, 'eagles');

      expect(latest.contests.map((row) => [row.contestId, row.squadFinish?.place])).toEqual([['new', 1], ['old-2', 1], ['old-1', 1]]);
      expect(latest.hasMore).toBe(true);
    });

    it('names the league\'s years with a final contest newest first, a closed one from what its close saved though its contests are gone', async () => {
      const context = build();
      entered(context, 'closed', '2025-05-10T00:00:00.000Z', 2025);
      context.close(2025, { closed: { endedAt: new Date('2025-05-10T00:00:00.000Z') } });
      entered(context, 'older', '2024-05-10T00:00:00.000Z', 2024);
      entered(context, 'new', '2026-01-10T00:00:00.000Z', 2026);

      await expect(context.service.listContestYears(LEAGUE)).resolves.toEqual([2026, 2025, 2024]);
    });

    it('lists nothing and reads no year when the league has no final contest', async () => {
      const context = build();
      const read = jest.spyOn(context.finishes.contests, 'findLatestEntered');

      await expect(context.service.listSquadLatestContests(LEAGUE, 'eagles')).resolves.toEqual({ contests: [], hasMore: false });
      expect(read).not.toHaveBeenCalled();
    });

    it('refuses a team of another league, with or without a finished year', async () => {
      const empty = build();
      const withYear = build();
      entered(withYear, 'jan', '2026-01-10T00:00:00.000Z', 2026);

      await expect(empty.service.listSquadLatestContests(LEAGUE, 'elsewhere')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
      await expect(withYear.service.listSquadLatestContests(LEAGUE, 'elsewhere')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    });
  });

  it('keeps a contest in the year its finishes were written for when its end time was never kept, dated by its settlement', async () => {
    const { contest, finish, service } = build();
    contest('old-pool', null);
    finish('old-pool', 2026, [['eagles', 1, 1]], new Date('2026-03-01T00:00:00.000Z'));

    const contests = await service.listYearContests(LEAGUE, 2026);

    expect(contests.map((row) => [row.contestId, row.completedAt.toISOString()])).toEqual([['old-pool', '2026-03-01T00:00:00.000Z']]);
  });

  it('narrows to a squad\'s counted contests, its Played count, every contest it placed in and not one it missed, with its own finish on each', async () => {
    const { contest, finish, service } = build();
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 1], ['bogeys', 2, 2], ['birdies', 2, 2]]);
    contest('open', '2026-07-20T22:00:00.000Z');
    finish('open', 2026, [['bogeys', 1, 1]]);
    contest('pga', '2026-05-20T22:00:00.000Z');
    finish('pga', 2026, [['eagles', 1, 1]]);

    const contests = await service.listSquadCountedContests(LEAGUE, 'bogeys', 2026, null);

    expect(contests.map((row) => [row.contestId, row.squadFinish])).toEqual([
      ['open', { place: 1, tied: false, points: 1000 }],
      ['masters', { place: 2, tied: true, points: 725 }],
    ]);
  });

  it('narrows to one cell of a squad\'s matrix row: only the counted contests it finished in that place', async () => {
    const { contest, finish, service } = build();
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 1]]);
    contest('pga', '2026-05-20T22:00:00.000Z');
    finish('pga', 2026, [['eagles', 2, 1]]);
    contest('us-open', '2026-06-20T22:00:00.000Z');
    finish('us-open', 2026, [['eagles', 1, 1]]);

    const contests = await service.listSquadCountedContests(LEAGUE, 'eagles', 2026, 1);

    expect(contests.map((row) => row.contestId)).toEqual(['us-open', 'masters']);
  });

  it('shows on a team\'s year the contests that counted, and in a league without the championship every contest it entered, said not to have counted', async () => {
    const { contest, finish, finishes, service } = build({ scoring: scoringOn(STANDARD_PROFILE, CUP_CONTESTS_PROFILE, new Set(['masters'])) });
    contest('masters', '2026-04-13T22:00:00.000Z');
    contest('fun', '2026-05-13T22:00:00.000Z');
    for (const id of ['masters', 'fun']) {
      finish(id, 2026, [['eagles', 1, 1]]);
      finishes.entrySquads.push({ contestId: id, squadId: 'eagles' });
    }
    const contestsWith = async (features: PlanFeature[]) => {
      const { contests } = await service.getSquadYearHistory(LEAGUE, 'eagles', 2026, new Set(features));
      return [contests.areCounted, contests.results.map((row) => row.contestId)];
    };

    await expect(contestsWith([PlanFeature.CHAMPIONSHIP])).resolves.toEqual([true, ['masters']]);
    await expect(contestsWith([])).resolves.toEqual([false, ['fun', 'masters']]);
  });

  it('gives a team the records it holds, outright or shared, in the record book\'s order with each time it set the value newest first, and none another team holds', async () => {
    const { past, service } = build();
    past('masters-2024', 2024, [['eagles', 1], ['birdies', 2]], { trophy: null });
    past('masters-2025', 2025, [['eagles', 1], ['birdies', 1]], { trophy: null });

    const book = await service.getRecords(LEAGUE);
    const { records } = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(records.held).toEqual(book.flatMap((row) => {
      const holdings = row.best.holders.filter((holder) => holder.squad.id === 'eagles').map(({ year, contest }) => ({ year, contest }));
      return holdings.length === 0 ? [] : [{ type: row.type, value: row.best.value, holdings }];
    }));
    expect(records.held.find((row) => row.type === RecordType.BIGGEST_FIELD_WON)?.holdings.map((row) => row.year)).toEqual([2025, 2024]);
    expect(records.held.map((row) => row.type)).not.toContain(RecordType.MOST_RUNNER_UPS);
  });

  it('refuses a squad of another league as not found, so a league never lists another\'s squad', async () => {
    const { service } = build();

    await expect(service.listSquadCountedContests(LEAGUE, 'elsewhere', 2026, null)).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    await expect(service.listSquadEnteredContests(LEAGUE, 'elsewhere', 2026)).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
    await expect(service.listRecentlyFinal(LEAGUE, 'elsewhere')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
  });

  it('marks a contest the championship profile does not count as not counted, keeps its finishes, and leaves it out of a squad\'s counted list', async () => {
    const { contest, finish, finishes, service } = build({ scoring: scoringOn(STANDARD_PROFILE, CUP_CONTESTS_PROFILE, new Set(['masters'])) });
    contest('masters', '2026-04-13T22:00:00.000Z');
    finish('masters', 2026, [['eagles', 1, 1]]);
    contest('fun', '2026-05-20T22:00:00.000Z');
    finish('fun', 2026, [['eagles', 1, 1]]);
    finishes.entrySquads.push({ contestId: 'masters', squadId: 'eagles' }, { contestId: 'fun', squadId: 'eagles' });

    const [all, counted] = await Promise.all([
      service.listSquadEnteredContests(LEAGUE, 'eagles', 2026),
      service.listSquadCountedContests(LEAGUE, 'eagles', 2026, null),
    ]);

    expect(all.map((row) => [row.contestId, row.count, row.squadFinish?.points ?? null])).toEqual([
      ['fun', ContestResultCount.NOT_COUNTED, 1000],
      ['masters', ContestResultCount.COUNTED, 1000],
    ]);
    expect(counted.map((row) => row.contestId)).toEqual(['masters']);
  });

  describe('a closed year', () => {
    /** 2025 closed with two counted contests, then changed in season. */
    function closedYear() {
      const context = build();
      context.finish('masters', 2025, [['eagles', 1, 2], ['bogeys', 1, 2], ['birdies', 3, 1]]);
      context.finish('open', 2025, [['birdies', 1, 1], ['eagles', 2, 1]], new Date('2025-07-20T00:00:00.000Z'));
      context.close(2025, {
        masters: { name: 'Masters Pick 6', enteredSquadIds: ['eagles', 'bogeys', 'birdies'] },
        open: { name: 'Open Pick 6', enteredSquadIds: ['birdies', 'eagles', 'bogeys'] },
      });
      // A change the close never saw: a rename and a finish moved after it.
      context.contest('masters', '2025-04-13T22:00:00.000Z', { name: 'Renamed since', championshipYear: 2025 });
      context.finishes.finishes.splice(0, context.finishes.finishes.length);
      return context;
    }

    it('lists the contests, winners and counts its close saved, newest first, whatever the contests say since, and scores nothing', async () => {
      const { readScoring, service } = closedYear();

      const contests = await service.listYearContests(LEAGUE, 2025);

      expect(contests.map((row) => [row.contestId, row.name, row.count, row.winners.map((winner) => winner.name), row.rankedEntryCount, row.squadFinish])).toEqual([
        ['open', 'Open Pick 6', ContestResultCount.COUNTED, ['Birdies'], 6, null],
        ['masters', 'Masters Pick 6', ContestResultCount.COUNTED, ['Bogeys', 'Eagles'], 6, null],
      ]);
      expect(readScoring).not.toHaveBeenCalled();
    });

    it('names the finished contests its close saved, newest first, whatever the contests say since', async () => {
      const { service } = closedYear();

      const contests = await service.listYearFinishedContests(LEAGUE, 2025);

      expect(contests.map((row) => [row.contestId, row.name, row.rankedEntryCount])).toEqual([['open', 'Open Pick 6', 6], ['masters', 'Masters Pick 6', 6]]);
    });

    it('lists a squad\'s counted contests, every one or one place\'s, with the place and points its close saved', async () => {
      const { service } = closedYear();

      const every = await service.listSquadCountedContests(LEAGUE, 'eagles', 2025, null);
      const firsts = await service.listSquadCountedContests(LEAGUE, 'eagles', 2025, 1);

      expect(every.map((row) => [row.contestId, row.squadFinish])).toEqual([
        ['open', { place: 2, tied: false, points: 800 }],
        ['masters', { place: 1, tied: true, points: 900 }],
      ]);
      expect(firsts.map((row) => row.contestId)).toEqual(['masters']);
    });

    it('lists the contests a squad entered, one it did not place in with no finish', async () => {
      const { service } = closedYear();

      const entered = await service.listSquadEnteredContests(LEAGUE, 'bogeys', 2025);

      expect(entered.map((row) => [row.contestId, row.squadFinish?.place ?? null])).toEqual([['open', null], ['masters', 1]]);
    });
  });
});

/** A Season Cup of `championshipYear` as the cups service ranks it: its places as [squad, position, points, trophy] and how many contests counted, on show once one has. */
function rankedCup(
  sportLeagueName: string,
  championshipYear: number,
  status: CupStatus,
  rows: Array<[Squad, number, number, CupTrophy | null]>,
  counted = 2,
): CrownedCupStandingsView {
  return {
    cup: {
      id: `cup-${sportLeagueName}-${championshipYear}`,
      championshipYear,
      sportLeagueId: `sl-${sportLeagueName}`,
      sportLeagueName,
      nameKind: CupName.SEASON,
      properName: null,
      status,
    },
    isShown: counted > 0,
    contestsCounted: counted,
    standings: rows.map(([standingSquad, position, points, trophy]): CupPlaceView => ({
      squad: standingSquad,
      position,
      tied: false,
      displayPosition: String(position),
      points,
      wins: 0,
      podiums: 0,
      contestsCounted: counted,
      movement: null,
      trophy,
    })),
  };
}

/** A cup's champions or leaders, as the cups service lists them for the summary. */
const championsOf = ({ standings, ...cup }: CrownedCupStandingsView): CupChampionsView => ({
  ...cup,
  winners: standings.filter((row) => row.position === 1 && row.points > 0).map((row) => row.squad),
});

/** One squad's row of a cup, as the cups service lists it. */
const squadCupOf = ({ standings, ...cup }: CrownedCupStandingsView, squadId: string): SquadCupView => ({
  ...cup,
  squadCount: standings.length,
  standing: standings.find((row) => row.squad.id === squadId) ?? null,
});

describe('HistoryService summary (#837)', () => {
  function buildSummary(years: ChampionshipYearSummaryView[], cups: CrownedCupStandingsView[], closed: number[] = years.filter((row) => row.isOver).map((row) => row.year)) {
    return historyOver({
      finishes: new InMemoryChampionship(),
      leagues: fakeLeagueRepo(),
      squads: fakeSquadRepo(),
      championship: {
        ...noChampionship(),
        listClosedYears: jest.fn().mockResolvedValue({ closedYears: closed, years: years.filter((row) => row.isOver) }),
        listOpenYears: jest.fn().mockReturnValue(years.filter((row) => !row.isOver)),
      },
      cups: { ...noCups(), listCupChampions: jest.fn().mockResolvedValue(cups.map(championsOf)) },
      closedYears: new InMemoryClosedYears(),
    });
  }

  it('lists every year with a championship or a cup newest first, the current one so far, with champions and each cup on show\'s champions or leaders by sports league, leaving out a cup nothing has counted in', async () => {
    const service = buildSummary(
      [{ year: 2026, isOver: false, leaders: [EAGLES] }, { year: 2025, isOver: true, leaders: [EAGLES, BIRDIES] }],
      [
        rankedCup('PGA Tour', 2026, CupStatus.OPEN, [[BOGEYS, 1, 900, null], [EAGLES, 2, 800, null]]),
        rankedCup('NFL', 2025, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION], [EAGLES, 2, 1200, CupTrophy.RUNNER_UP]]),
        rankedCup('LPGA Tour', 2025, CupStatus.OPEN, [[EAGLES, 1, 0, null], [BIRDIES, 1, 0, null]], 0),
        rankedCup('NFL', 2024, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION]]),
        // No champion that year and no contest counted in its one cup: the year is not sent (#4392).
        rankedCup('LPGA Tour', 2023, CupStatus.OPEN, [[EAGLES, 1, 0, null]], 0),
      ],
      // A year with only a cup in it is over once the league's year has closed.
      [2025, 2024],
    );

    const summary = await service.getSummary(LEAGUE);

    expect(summary.years.map((row) => [
      row.year,
      row.isOver,
      row.champions.map((champion) => champion.name),
      row.cups.map((cup) => [cup.cup.sportLeagueName, cup.contestsCounted, cup.winners.map((winner) => winner.name)]),
    ])).toEqual([
      [2026, false, ['Eagles'], [['PGA Tour', 2, ['Bogeys']]]],
      [2025, true, ['Birdies', 'Eagles'], [['NFL', 2, ['Birdies']]]],
      [2024, true, [], [['NFL', 2, ['Birdies']]]],
    ]);
  });

  it('counts championships from years over only and cups from crowned ones only, naming every squad tied on the most', async () => {
    const service = buildSummary(
      [
        { year: 2026, isOver: false, leaders: [BOGEYS] },
        { year: 2025, isOver: true, leaders: [EAGLES, BIRDIES] },
        { year: 2024, isOver: true, leaders: [EAGLES] },
      ],
      [
        rankedCup('PGA Tour', 2026, CupStatus.OPEN, [[BOGEYS, 1, 900, null]]),
        rankedCup('NFL', 2025, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION], [BOGEYS, 1, 1500, CupTrophy.CHAMPION]]),
        rankedCup('PGA Tour', 2025, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION]]),
      ],
    );

    const { tiles } = await service.getSummary(LEAGUE);

    expect(tiles.map((tile) => [tile.tile, tile.count, tile.squads.map((tied) => tied.name)])).toEqual([
      [SummaryTile.MOST_CHAMPIONSHIPS, 2, ['Eagles']],
      [SummaryTile.MOST_CUPS, 2, ['Birdies']],
    ]);
  });

  it('gives a league with no history no years and tiles at 0 naming nobody', async () => {
    const summary = await buildSummary([], []).getSummary(LEAGUE);

    expect(summary.years).toEqual([]);
    expect(summary.tiles.map((tile) => [tile.tile, tile.count, tile.squads])).toEqual([
      [SummaryTile.MOST_CHAMPIONSHIPS, 0, []],
      [SummaryTile.MOST_CUPS, 0, []],
    ]);
  });
});

describe('HistoryService squad year (#872)', () => {
  function standing(rowSquad: Squad, position: number, points: number, movement: number | null): ChampionshipStandingView {
    return {
      squad: rowSquad,
      position,
      tied: false,
      displayPosition: String(position),
      points,
      finishes: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      podiums: 1,
      medals: { firsts: 1, seconds: 0, thirds: 0, topTens: 1 },
      played: 1,
      movement,
    };
  }

  function buildSquadYear(standings: ChampionshipStandingView[], cups: CrownedCupStandingsView[], isOver = false) {
    const year: ChampionshipYearView = {
      leagueId: LEAGUE,
      year: 2026,
      cupName: 'Derek\'s Pool Cup',
      isOver,
      contestsCounted: 4,
      contestsToGo: 2,
      standings: withPodium(standings),
      tiles: [],
    };
    const getClosedSquadYear = jest.fn((_leagueId: string, of: Squad) => Promise.resolve(isOver ? squadChampionshipYearOf(year, of.id) : null));
    const openYear = openYearsOn([]);
    const getOpenYear = jest.fn().mockResolvedValue(year);
    const listSquadCupsOfYear = jest.fn((_openYear: OpenYears, of: Squad) => Promise.resolve(cups.map((cup) => squadCupOf(cup, of.id))));
    const listSquadCupsOfClosedYear = jest.fn((_leagueId: string, of: Squad) => Promise.resolve(cups.map((cup) => squadCupOf(cup, of.id))));
    const service = historyOver({
      finishes: new InMemoryChampionship(),
      leagues: fakeLeagueRepo(),
      squads: fakeSquadRepo({
        findById: jest.fn((id: string) => Promise.resolve([...SQUADS, squad('elsewhere', 'Elsewhere', 'league-2')].find((row) => row.id === id) ?? null)),
        findAllOfLeague: jest.fn().mockResolvedValue([...SQUADS, { ...squad('gone', 'Albatross'), status: SquadStatus.INACTIVE }]),
      }),
      championship: { ...noChampionship(), getClosedSquadYear, loadOpenYear: jest.fn().mockResolvedValue(openYear), getOpenYear, getYear: jest.fn().mockResolvedValue(year) },
      cups: { ...noCups(), listSquadCupsOfClosedYear, listSquadCupsOfYear, listCrownedStandings: jest.fn().mockResolvedValue(cups.filter((cup) => cup.cup.status === CupStatus.CROWNED)) },
      closedYears: new InMemoryClosedYears(),
    });
    return { service, openYear, listSquadCupsOfYear, getOpenYear };
  }

  it('keeps the squad\'s own championship row with its place of N and points behind 1st', async () => {
    const { service } = buildSquadYear(
      [standing(EAGLES, 1, 2400, 1), standing(BIRDIES, 2, 1800, -1), standing(BOGEYS, 3, 900, 0)],
      [],
    );

    const view = await service.getSquadYearHistory(LEAGUE, 'birdies', 2026, EVERY_FEATURE);

    expect(view.championship.place).toMatchObject({
      cupName: 'Derek\'s Pool Cup',
      isOver: false,
      squadCount: 3,
      pointsBehindLeader: 600,
      contestsCounted: 4,
      contestsToGo: 2,
      standing: { position: 2, points: 1800, movement: -1 },
    });
  });

  it('lists only the cups of the season on show that the squad has a row in, in the cups\' own order, each with its counted contests', async () => {
    const { service, openYear, listSquadCupsOfYear } = buildSquadYear(
      [standing(EAGLES, 1, 2400, null), standing(BIRDIES, 2, 1800, null)],
      [
        rankedCup('NFL', 2026, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION]], 1),
        rankedCup('PGA Tour', 2026, CupStatus.OPEN, [[EAGLES, 1, 900, null], [BIRDIES, 2, 800, null]], 3),
        rankedCup('LPGA Tour', 2026, CupStatus.OPEN, [[BIRDIES, 1, 0, null]], 0),
        rankedCup('NBA', 2026, CupStatus.OPEN, [[EAGLES, 1, 400, null]]),
      ],
    );

    const view = await service.getSquadYearHistory(LEAGUE, 'birdies', 2026, EVERY_FEATURE);

    expect(listSquadCupsOfYear).toHaveBeenCalledWith(openYear, BIRDIES, 2026);
    expect(view.cups.places.map((cup) => [cup.cup.sportLeagueName, cup.contestsCounted, cup.standing.position, cup.standing.trophy])).toEqual([
      ['NFL', 1, 1, CupTrophy.CHAMPION],
      ['PGA Tour', 3, 2, null],
    ]);
  });

  it('has no championship row for a squad missing from the standings, such as an inactive one that placed in nothing', async () => {
    const { service } = buildSquadYear([standing(EAGLES, 1, 2400, null)], []);

    const view = await service.getSquadYearHistory(LEAGUE, 'bogeys', 2026, EVERY_FEATURE);

    expect(view.championship).toEqual({ lockedBy: null, place: null });
    expect(view.cups).toEqual({ lockedBy: null, places: [] });
  });

  it('says whether the year is over on the squad\'s year itself, so a squad with no championship row still reads as final or so far', async () => {
    expect((await buildSquadYear([standing(EAGLES, 1, 2400, null)], [], true).service.getSquadYearHistory(LEAGUE, 'bogeys', 2026, EVERY_FEATURE)).isOver).toBe(true);
    expect((await buildSquadYear([standing(EAGLES, 1, 2400, null)], []).service.getSquadYearHistory(LEAGUE, 'bogeys', 2026, EVERY_FEATURE)).isOver).toBe(false);
  });

  it('gives every active squad\'s year in name order and no inactive one\'s, each as the squad\'s own page shows it, for the year in review', async () => {
    const { service } = buildSquadYear(
      [standing(EAGLES, 1, 2400, null), standing(BIRDIES, 2, 1800, null)],
      [rankedCup('NFL', 2026, CupStatus.CROWNED, [[BIRDIES, 1, 1500, CupTrophy.CHAMPION], [EAGLES, 2, 1100, CupTrophy.RUNNER_UP]], 1)],
      true,
    );

    const years = await service.getLeagueSquadYears(LEAGUE, 2026);

    expect(years.map((year) => year.squad.name)).toEqual(['Birdies', 'Bogeys', 'Eagles']);
    for (const year of years) {
      const page = await service.getSquadYearHistory(LEAGUE, year.squad.id, 2026, EVERY_FEATURE);
      expect([year.year, year.isOver, year.championship, year.cups]).toEqual([page.year, page.isOver, page.championship.place, page.cups.places]);
    }
  });

  it('reads no place of a section the league lacks and names the feature, the other section still shown', async () => {
    const standings = [standing(EAGLES, 1, 2400, null)];
    const cups = [rankedCup('PGA Tour', 2026, CupStatus.OPEN, [[EAGLES, 1, 900, null]], 3)];
    const neither = buildSquadYear(standings, cups);
    const cupsOnly = buildSquadYear(standings, cups);

    const locked = await neither.service.getSquadYearHistory(LEAGUE, 'eagles', 2026, new Set());
    const withCups = await cupsOnly.service.getSquadYearHistory(LEAGUE, 'eagles', 2026, new Set([PlanFeature.CUP_STANDINGS]));

    expect([locked.championship, locked.cups]).toEqual([{ lockedBy: PlanFeature.CHAMPIONSHIP, place: null }, { lockedBy: PlanFeature.CUP_STANDINGS, places: [] }]);
    expect(neither.getOpenYear).not.toHaveBeenCalled();
    expect(neither.listSquadCupsOfYear).not.toHaveBeenCalled();
    expect([withCups.championship.lockedBy, withCups.cups.lockedBy, withCups.cups.places.length]).toEqual([PlanFeature.CHAMPIONSHIP, null, 1]);
    expect(cupsOnly.getOpenYear).not.toHaveBeenCalled();
  });

  it('refuses a squad of another league with SQUAD_NOT_FOUND', async () => {
    const { service } = buildSquadYear([], []);

    await expect(service.getSquadYearHistory(LEAGUE, 'elsewhere', 2026, EVERY_FEATURE)).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
  });
});

describe('HistoryService squad history (#872)', () => {
  function standingRow(rowSquad: Squad, position: number, points: number, finishes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]): ChampionshipStandingView {
    return {
      squad: rowSquad,
      position,
      tied: false,
      displayPosition: String(position),
      points,
      finishes,
      podiums: 0,
      medals: { firsts: finishes[0] ?? 0, seconds: finishes[1] ?? 0, thirds: finishes[2] ?? 0, topTens: 0 },
      played: 1,
      movement: null,
    };
  }

  function buildHistory(years: Record<number, { isOver: boolean; standings: ChampionshipStandingView[]; cups: CrownedCupStandingsView[] }>, finishRows: SettledContestSquadFinish[] = []) {
    const finishes = new InMemoryChampionship();
    finishes.finishes.push(...finishRows);
    const byYear = new Map(Object.entries(years).map(([year, row]) => [Number(year), row]));
    const yearNumbers = [...byYear.keys()].sort((left, right) => right - left);
    const closedYears = new InMemoryClosedYears();
    const closedNumbers = yearNumbers.filter((year) => byYear.get(year)?.isOver === true);
    for (const championshipYear of closedNumbers) closeInMemoryYear(closedYears, finishes, { leagueId: LEAGUE, championshipYear }, { squads: SQUADS });
    const cups = yearNumbers.flatMap((year) => byYear.get(year)?.cups ?? []);
    return historyOver({
      finishes,
      leagues: fakeLeagueRepo(),
      squads: fakeSquadRepo({ findAllOfLeague: jest.fn().mockResolvedValue(SQUADS) }),
      championship: {
        ...noChampionship(),
        listClosedSquadYears: jest.fn().mockResolvedValue({ years: closedNumbers.map((year) => ({ year, isOver: true, championship: null })), playedYears: new Set(closedNumbers) }),
        loadOpenYears: jest.fn(async (_leagueId: string, closed: readonly number[]) => openYearsOn(finishRows.filter((finish) => !closed.includes(finish.championshipYear)))),
        getSquadYears: jest.fn((_closed: ClosedSquadYears, _openYears: OpenYears, of: Squad, cupYears: ReadonlySet<number>) => yearNumbers
          .filter((year) => (byYear.get(year)?.standings.length ?? 0) > 0 || cupYears.has(year))
          .map((year) => squadChampionshipYearOf({
            leagueId: LEAGUE,
            year,
            cupName: 'Derek\'s Pool Cup',
            isOver: byYear.get(year)?.isOver ?? false,
            contestsCounted: 2,
            contestsToGo: 0,
            standings: withPodium(byYear.get(year)?.standings ?? []),
            tiles: [],
          }, of.id))),
      },
      cups: { ...noCups(), listSquadCups: jest.fn((_openYears: OpenYears, of: Squad) => Promise.resolve(cups.map((cup) => squadCupOf(cup, of.id)))) },
      closedYears,
    });
  }

  it('answers a year line with only the rows the squad placed in: no championship row with nothing played, no cup with nothing counted, and no year with neither', async () => {
    const unplayed = { ...standingRow(EAGLES, 2, 0), played: 0 };
    const service = buildHistory({
      2025: { isOver: true, standings: [unplayed], cups: [rankedCup('PGA Tour', 2025, CupStatus.CROWNED, [[EAGLES, 1, 1200, CupTrophy.CHAMPION]]), rankedCup('NFL', 2025, CupStatus.CROWNED, [[EAGLES, 2, 0, null]], 0)] },
      2024: { isOver: true, standings: [unplayed], cups: [] },
    });

    const history = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(history.years.placed.map((year) => [year.year, year.championship, year.cups.map((row) => row.cup.sportLeagueName)])).toEqual([[2025, null, ['PGA Tour']]]);
  });

  it('reads the squad\'s year for every league year newest first, and shelves its championship podiums of years over and its crowned cups\' trophies', async () => {
    const service = buildHistory({
      2026: { isOver: false, standings: [standingRow(EAGLES, 1, 900)], cups: [] },
      2025: {
        isOver: true,
        standings: [standingRow(BIRDIES, 1, 2000), standingRow(EAGLES, 2, 1500)],
        cups: [
          rankedCup('NBA', 2025, CupStatus.OPEN, [[EAGLES, 1, 800, null]]),
          rankedCup('NFL', 2025, CupStatus.CROWNED, [[EAGLES, 3, 400, CupTrophy.THIRD]]),
          rankedCup('PGA Tour', 2025, CupStatus.CROWNED, [[EAGLES, 1, 1200, CupTrophy.CHAMPION]]),
        ],
      },
      2024: { isOver: true, standings: [standingRow(EAGLES, 4, 300)], cups: [] },
    });

    const history = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(history.years.placed.map((year) => [year.year, year.championship?.standing.position])).toEqual([[2026, 1], [2025, 2], [2024, 4]]);
    // The running year's lead is no trophy; 4th is off the podium; an open cup's lead is none either.
    expect(history.trophyCase.trophies.map((row) => [row.kind, row.year, row.trophy, row.kind === TrophyKind.CUP ? row.cup.sportLeagueName : row.cupName])).toEqual([
      [TrophyKind.CHAMPIONSHIP, 2025, CupTrophy.RUNNER_UP, 'Derek\'s Pool Cup'],
      [TrophyKind.CUP, 2025, CupTrophy.THIRD, 'NFL'],
      [TrophyKind.CUP, 2025, CupTrophy.CHAMPION, 'PGA Tour'],
    ]);
  });

  it('gives no championship trophy for a podium place at 0 points', async () => {
    const service = buildHistory({ 2025: { isOver: true, standings: [standingRow(EAGLES, 1, 0)], cups: [] } });

    const history = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(history.trophyCase.trophies).toEqual([]);
  });

  it('counts the squad\'s 1sts, 2nds, 3rds and top tens over every contest it placed in, every year, leaving out other squads', async () => {
    const row = (contestId: string, squadId: string, championshipYear: number, place: number): SettledContestSquadFinish => ({
      leagueId: LEAGUE, championshipYear, squadId, contestId, place, tiedCount: 1, rankedEntryCount: 20, settledAt: new Date(`${String(championshipYear)}-06-01T00:00:00.000Z`),
    });
    const service = buildHistory({
      2026: { isOver: false, standings: [standingRow(EAGLES, 2, 600)], cups: [] },
      2025: { isOver: true, standings: [standingRow(EAGLES, 1, 2000)], cups: [] },
    }, [
      row('masters', 'eagles', 2026, 1),
      row('just-for-fun', 'eagles', 2026, 3),
      row('open', 'eagles', 2026, 12),
      row('masters', 'birdies', 2026, 2),
      row('super-bowl', 'eagles', 2025, 2),
    ]);

    const history = await service.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    expect(history.trophyCase.medals).toEqual({ firsts: 1, seconds: 1, thirds: 1, topTens: 3 });
  });

  it('holds nothing in a section the league lacks and names the feature, one section never locking another', async () => {
    const year = { isOver: true, standings: [standingRow(EAGLES, 1, 2000)], cups: [rankedCup('PGA Tour', 2025, CupStatus.CROWNED, [[EAGLES, 1, 1200, CupTrophy.CHAMPION]])] };
    const read = (features: PlanFeature[]) => buildHistory({ 2025: year }).getSquadAllTimeHistory(LEAGUE, 'eagles', new Set(features));

    await expect(read([])).resolves.toEqual({
      squad: EAGLES,
      trophyCase: { lockedBy: PlanFeature.TROPHY_SHELF, medals: null, trophies: [], plates: [] },
      recurringContests: { lockedBy: PlanFeature.TROPHY_SHELF, sportLeagues: [] },
      records: { lockedBy: PlanFeature.RECORD_BOOK, held: [] },
      years: { lockedBy: PlanFeature.PAST_YEARS, placed: [] },
    });
    const shelfAlone = await read([PlanFeature.TROPHY_SHELF]);
    expect([shelfAlone.trophyCase.lockedBy, shelfAlone.trophyCase.trophies.length, shelfAlone.years]).toEqual([null, 2, { lockedBy: PlanFeature.PAST_YEARS, placed: [] }]);
    const yearsAlone = await read([PlanFeature.PAST_YEARS, PlanFeature.CUP_STANDINGS]);
    expect([yearsAlone.trophyCase.medals, yearsAlone.years.placed.map((row) => [row.championship, row.cups.length])]).toEqual([null, [[null, 1]]]);
  });

  it('refuses a squad of another league with SQUAD_NOT_FOUND', async () => {
    await expect(buildHistory({}).getSquadAllTimeHistory(LEAGUE, 'elsewhere', EVERY_FEATURE)).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
  });
});

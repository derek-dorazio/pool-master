/**
 * Squares (#711, docs/DOMAIN-OPERATIONS.md *Squares*): a 10x10 grid on one Game. The scoring rules
 * (`squaresScoringMoments`, `squaresWinners`), claiming and clearing boxes, drawing the digits and
 * settling the contest with its game, against the stateful in-memory world, so the tests assert
 * stored boxes, entry statuses, frozen winners and standings rather than calls.
 *
 * One game, the Chiefs at home to the Eagles. Alice and Bob each have an entry, and Carol is the
 * commissioner, with no entry of her own.
 */
import { settleCorrected } from '../../support/settle-corrected';
import { gameReadersOver } from '../../support/in-memory-match-reads';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { expect, jest } from '@jest/globals';
import {
  JobSchedule, JobStartedAs,
  CodedError, BackgroundJobStatus,
  BackgroundJobType,
  JobErrorType,
  ContestEntryStatus,
  ContestStatus,
  LeagueRole,
  MatchStatus,
  ContestType,
  Sport,
  HomeAway,
  PeriodKind,
  hasEverySquaresScoringMoment,
  isLocked,
  squaresLiveBox,
  squaresScoreLines,
  squaresScoringMoments,
  squaresWinners,
  type ContestEntry,
  type SportEventRoundMatchGame,
  type SportEventRoundMatchResults,
  entrySlotIdsOf,
  StartPrecision,
  BackgroundJobSubjectKind,
} from '@poolmaster/shared/domain';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import type { DrawnSquares } from '../../../packages/core-api/src/modules/notifications';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaJobHandler, viaMemberRequest, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import type { ChampionshipService } from '../../../packages/core-api/src/modules/championship/service';
import { SquaresService, type SquaresActor } from '../../../packages/core-api/src/modules/selections/squares-service';
import { SquaresAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/squares-auto-draw-scheduler';
import { drawSquaresBoardJobHandler } from '../../../packages/core-api/src/modules/selections/squares-draw-job-handler';
import { homeAwayOf, withHomeAway, type HomeAwayFields, squaresGameOf } from '../../support/match-sides';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { InMemorySquares } from '../../support/in-memory-squares';
import { testDomainEvents } from '../../support/domain-events';
import { DrawSquaresBoardJobPayloadSchema } from '../../../packages/core-api/src/modules/selections/squares-draw-job';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { withTypeDefinition } from '../../support/contest-type-definitions';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';
import { firstRunAfterMsOf } from '../../../packages/core-api/src/core/first-run-offset';
import { JobLockKey } from '../../../packages/core-api/src/core/job-lock';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const HOUR = 60 * 60 * 1000;
const T0 = new Date('2027-01-20T00:00:00.000Z');
const KICKOFF = new Date('2027-02-07T23:30:00.000Z');
const later = (when: Date, hours: number) => new Date(when.getTime() + hours * HOUR);

/**
 * A decided Game's settlement as its jobs run it (#2691): the game job's contest ids, then each
 * contest's own job. Answers how many contests completed.
 */
async function settleGame(settlement: ContestSettlementService, sportEventRoundMatchGameId: string, { completedAt }: { completedAt: Date }): Promise<number> {
  let completed = 0;
  for (const contestId of (await settlement.squaresContestsToSettleOnGame(sportEventRoundMatchGameId)).contestIds) {
    if (await settlement.settleGameContest({ contestId, sportEventRoundMatchGameId, completedAt })) completed += 1;
  }
  return completed;
}
/** The digits 0 to 9 in order: row and column positions then equal the digits, which keeps the arithmetic readable. */
const IN_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

function setup(options: { status?: ContestStatus; maxSquaresPerEntry?: number } = {}) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const squares = new InMemorySquares(world, T0, games);
  const league = world.addLeague();
  const superBowl = world.addSportEvent({ name: 'Super Bowl', startDate: KICKOFF, sport: Sport.FOOTBALL });
  const game = games.addGame(superBowl.id, 1, KICKOFF);
  const contest = world.addContest(league.id, {
    name: 'Office squares',
    status: options.status ?? ContestStatus.OPEN,
    contestType: ContestType.SQUARES,
    sportEventIds: [superBowl.id],
    squaresGame: squaresGameOf(game.id),
  });
  world.addConfiguration(contest.id, {
    rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: options.maxSquaresPerEntry ?? 10 },
  });

  const commissioner = world.addUser({ email: 'carol@example.com' });
  world.addMember(league.id, commissioner.id, { role: LeagueRole.COMMISSIONER });
  const users = new Map<string, string>([['Carol', commissioner.id]]);
  const enter = (name: string): ContestEntry => {
    const user = world.addUser({ email: `${name.toLowerCase()}@example.com` });
    world.addMember(league.id, user.id);
    const squad = world.addSquad(league.id, `${name}'s Squares`);
    world.addSquadMember(squad.id, user.id);
    users.set(name, user.id);
    const entry: ContestEntry = {
      id: `entry-${name.toLowerCase()}`, contestId: contest.id, squadId: squad.id, entryNumber: 1, name,
      // A squares entry keeps one row, on the game's slot (#2016).
      slots: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId, status: ContestEntryStatus.DRAFT })),
      createdAt: T0, updatedAt: T0,
    };
    world.entries.set(entry.id, entry);
    return entry;
  };
  const alice = enter('Alice');
  const bob = enter('Bob');

  let now = later(KICKOFF, -24);
  // The draws the service asked receipts for, one per draw (#867).
  const receipts: DrawnSquares[] = [];
  // The reads a test counts (#1201).
  const repos = {
    contests: world.contestRepo(),
    entries: world.entryRepo(),
    entriesWithSquads: world.entriesWithSquads(),
    matches: games.matchRepo(),
    field: games.fieldRepo(),
    squares: squares.repo(),
  };
  const serviceDeps: ConstructorParameters<typeof SquaresService>[0] = {
    contests: repos.contests,
    configurations: world.configurationRepo(),
    entries: repos.entries,
    entriesWithSquads: repos.entriesWithSquads,
    memberships: world.membershipRepo(),
    squadMemberships: world.squadMembershipRepo(),
    gameResults: gameReadersOver(repos.matches).gameResults,
    field: repos.field,
    participants: games.participantRepo(),
    squares: repos.squares,
    standings: world.standingRepo(),
    receipts: { squaresDrawn: async (drawn) => { receipts.push(drawn); } },
    now: () => now,
    drawSeed: () => 'seed',
  };
  const service = calledVia(new SquaresService(serviceDeps), viaMemberRequest);
  const deps = world.contestServiceDeps({ ...games.gameReaders(), participants: games.participantRepo(), eventField: games.fieldService() });
  const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...games.gameReaders(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: squares.repo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

  const actor = (name: string, isRootAdmin = false): SquaresActor => ({ userId: expectDefined(users.get(name)), isRootAdmin });
  /**
   * Changes the match and its Game 1, the Game the contest is played on: a kickoff moved moves the
   * Game's too, and its lock with it while that lock is still ahead, as the lock writer does (#3078).
   */
  const updateGame = (changes: HomeAwayFields & Partial<SportEventRoundMatchResults>) => {
    const changed = withHomeAway(expectDefined(games.matches.get(game.id)), changes);
    const { scheduledDate } = changes;
    const moved = (each: SportEventRoundMatchGame) => ({ ...each, scheduledDate: scheduledDate ?? null, locksAt: isLocked(each, now) ? each.locksAt : scheduledDate ?? each.locksAt });
    games.putMatches([scheduledDate === undefined ? changed : { ...changed, games: changed.games.map((each) => (each.gameNumber === 1 ? moved(each) : each)) }]);
  };
  /** Draws digits in order, as if the shuffle had left them unmoved, so a score's last digits name its box. */
  const drawInOrder = () => {
    squares.putDraw({ contestId: contest.id, seed: 'seed', rowDigits: IN_ORDER, columnDigits: IN_ORDER, drawnByUserId: null, drawnAt: T0 });
  };
  return {
    world, games, squares, contest, superBowl, game, gameId: squaresGameOf(game.id).sportEventRoundMatchGameId, alice, bob, service, serviceDeps, deps, settlement, actor, updateGame, drawInOrder, receipts, repos,
    setNow: (when: Date) => { now = when; },
    contestStatus: () => expectDefined(world.contests.get(contest.id)).status,
    entryStatus: (entry: ContestEntry) => expectDefined(world.entries.get(entry.id)).slots[0]?.status,
  };
}

async function expectRefused(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  if (!(error instanceof CodedError)) throw new Error(`expected a CodedError ${code}, got ${String(error)}`);
  expect(error).toMatchObject({ code });
}

/** A quarter's running score on a test match's Game 1, home (side 2) and away (side 1), as the legacy match builder takes it. */
const period = (periodNumber: number, homeScore: number, awayScore: number) => ({ periodNumber, homeScore, awayScore });

/** Side 1's and side 2's own points in one period. */
type PeriodPoints = readonly [number, number];

/**
 * One Game built from each side's own points per period (#2046): regulation periods first, then
 * overtime, its score the sum, as a feed writes it. Side 1 runs down the rows, side 2 across.
 */
function gameOf(options: { status?: MatchStatus; periods: readonly PeriodPoints[]; overtime?: readonly PeriodPoints[]; neutral?: boolean; of?: SportEventRoundMatchResults; gameNumber?: number }): SportEventRoundMatchGame {
  const { status = MatchStatus.IN_PROGRESS, periods, overtime = [], neutral = false, of, gameNumber = 3 } = options;
  const sideOf = (index: 0 | 1) => {
    const periodScores = [
      ...periods.map((points, at) => ({ kind: PeriodKind.REGULAR, periodNumber: at + 1, score: points[index] })),
      ...overtime.map((points, at) => ({ kind: PeriodKind.OVERTIME, periodNumber: at + 1, score: points[index] })),
    ];
    const started = periodScores.length > 0 || status === MatchStatus.COMPLETED;
    return {
      sportEventRoundMatchSideId: `side-${String(index + 1)}`, sideNumber: index + 1,
      score: started ? periodScores.reduce((total, period) => total + period.score, 0) : null,
      position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores,
    };
  };
  return {
    id: of === undefined ? 'game-3' : squaresGameOf(of.id, gameNumber).sportEventRoundMatchGameId,
    sportEventId: of?.sportEventId ?? 'event', sportEventRoundMatchId: of?.id ?? 'series', sportEventSlotId: 'event-slot', gameNumber, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME, locksAt: null,
    isNeutralSite: neutral, status, completedAt: status === MatchStatus.COMPLETED ? KICKOFF : null, movedToGameId: null, lastProviderNotificationAt: null,
    createdAt: T0, updatedAt: T0,
    sides: [{ sideNumber: 1, homeAway: neutral ? HomeAway.NONE : HomeAway.AWAY }, { sideNumber: 2, homeAway: neutral ? HomeAway.NONE : HomeAway.HOME }],
    sideResults: [sideOf(0), sideOf(1)],
  };
}

const moment = (periodNumber: number, row: number, column: number, isFinal = false) => ({ periodNumber, isFinal, row, column });

describe('squaresScoringMoments', () => {
  it('takes each period\'s running score before the last by side number, and no final while the Game is still being played', () => {
    const moments = squaresScoringMoments(gameOf({ periods: [[0, 3], [7, 7], [7, 7]] }), 4);
    expect(moments).toEqual([moment(1, 0, 3), moment(2, 7, 10), moment(3, 14, 17)]);
  });

  it('scores the last moment on the final score with overtime counted in it, marks only that moment final, and writes no moment for the fourth period\'s end', () => {
    const moments = squaresScoringMoments(gameOf({ status: MatchStatus.COMPLETED, periods: [[7, 7], [7, 7], [7, 7], [7, 7]], overtime: [[0, 3]] }), 4);
    expect(moments).toEqual([moment(1, 7, 7), moment(2, 14, 14), moment(3, 21, 21), moment(4, 28, 31, true)]);
    expect(moments.filter((each) => each.isFinal)).toHaveLength(1);
  });

  it('reads rows as side 1 and columns as side 2 on a neutral-site Game, where neither side is home', () => {
    const [first] = squaresScoringMoments(gameOf({ neutral: true, periods: [[10, 3]] }), 4);
    expect(first).toEqual(moment(1, 10, 3));
  });
});

describe('hasEverySquaresScoringMoment', () => {
  it('waits for every period end before the last and the final', () => {
    expect(hasEverySquaresScoringMoment([moment(1, 0, 0), moment(2, 0, 0), moment(4, 0, 0, true)], 4)).toBe(false);
    expect(hasEverySquaresScoringMoment([moment(1, 0, 0), moment(2, 0, 0), moment(3, 0, 0)], 4)).toBe(false);
    expect(hasEverySquaresScoringMoment([moment(1, 0, 0), moment(2, 0, 0), moment(3, 0, 0), moment(4, 0, 0, true)], 4)).toBe(true);
  });
});

describe('squaresWinners', () => {
  const draw = { rowDigits: [5, 0, 1, 2, 3, 4, 6, 7, 8, 9], columnDigits: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0] };

  it('finds the box whose row holds side 1\'s last digit and whose column holds side 2\'s, keeping the moment', () => {
    // Side 1 has 10, side 2 has 17: the row with 0 is position 1, the column with 7 is position 2.
    const [winner] = squaresWinners(draw, [moment(4, 10, 17, true)], [{ rowIndex: 1, columnIndex: 2, contestEntryId: 'entry-a' }]);
    expect(winner).toEqual({ periodNumber: 4, isFinal: true, rowIndex: 1, columnIndex: 2, contestEntryId: 'entry-a' });
  });

  it('names no winner for a moment whose box nobody claimed', () => {
    const [winner] = squaresWinners(draw, [moment(1, 0, 3)], [{ rowIndex: 0, columnIndex: 0, contestEntryId: 'entry-a' }]);
    expect(winner).toMatchObject({ rowIndex: 1, columnIndex: 6, contestEntryId: null });
  });
});

describe('squaresScoreLines', () => {
  it('gives each side\'s points per period and its total for a live Game, the period being played counting from the score now', () => {
    const game = gameOf({ periods: [[7, 3], [0, 7]] });
    // Into the third quarter: the score now is the score at the second's end, so the third has none yet.
    expect(squaresScoreLines(game, 4)).toEqual({
      row: { periods: [7, 0, 0, null], total: 7 },
      column: { periods: [3, 7, 0, null], total: 10 },
      livePeriodNumber: 3,
    });
  });

  it('runs a completed Game\'s last period to its final score, overtime included, and has no live period', () => {
    const game = gameOf({ status: MatchStatus.COMPLETED, periods: [[7, 7], [7, 7], [7, 7], [7, 7]], overtime: [[0, 3]] });
    const lines = squaresScoreLines(game, 4);
    expect(lines.row).toEqual({ periods: [7, 7, 7, 7], total: 28 });
    expect(lines.column).toEqual({ periods: [7, 7, 7, 10], total: 31 });
    expect(lines.livePeriodNumber).toBeNull();
  });

  it('leaves every period and total empty before kickoff', () => {
    expect(squaresScoreLines(gameOf({ status: MatchStatus.SCHEDULED, periods: [] }), 4)).toEqual({
      row: { periods: [null, null, null, null], total: null },
      column: { periods: [null, null, null, null], total: null },
      livePeriodNumber: null,
    });
  });
});

describe('squaresLiveBox', () => {
  it('places the period being played at the box of the score now once the digits are drawn, and nowhere before', () => {
    const lines = squaresScoreLines(gameOf({ periods: [[7, 3], [6, 0]] }), 4);
    const draw = { rowDigits: IN_ORDER, columnDigits: IN_ORDER };
    expect(squaresLiveBox(draw, lines)).toEqual({ periodNumber: 3, rowIndex: 3, columnIndex: 3 });
    expect(squaresLiveBox(null, lines)).toBeNull();
  });
});

describe('SquaresService claiming boxes', () => {
  it('lets a member claim an empty box for their own entry, and shows it on the board under the entry\'s name', async () => {
    const context = setup();
    const board = await context.service.claim(context.contest.id, 2, 3, context.alice.id, context.actor('Alice'));
    expect(board.boxes).toEqual([{ rowIndex: 2, columnIndex: 3, contestEntryId: context.alice.id, entryName: 'Alice' }]);
    expect(board.claimsOpen).toBe(true);
    expect(board.entries.find((entry) => entry.contestEntryId === context.alice.id)?.boxCount).toBe(1);
  });

  it('names each board entry\'s team, so the entry\'s (i) can read it on demand', async () => {
    const context = setup();
    const board = await context.service.getBoard(context.contest.id, context.actor('Alice'));
    expect(board.entries.find((entry) => entry.contestEntryId === context.alice.id)?.squadId).toBe(context.alice.squadId);
  });

  it('refuses a member claiming a box for another squad\'s entry, and stores nothing', async () => {
    const context = setup();
    await expectRefused(context.service.claim(context.contest.id, 0, 0, context.bob.id, context.actor('Alice')), 'ENTRY_ACCESS_DENIED');
    expect(context.squares.boxesOf(context.contest.id)).toEqual([]);
  });

  it('lets the commissioner claim and clear boxes for any entry', async () => {
    const context = setup();
    await context.service.claim(context.contest.id, 0, 0, context.bob.id, context.actor('Carol'));
    expect(context.squares.boxesOf(context.contest.id).map((box) => box.contestEntryId)).toEqual([context.bob.id]);
    await context.service.clear(context.contest.id, 0, 0, context.actor('Carol'));
    expect(context.squares.boxesOf(context.contest.id)).toEqual([]);
  });

  it.each<[string, (context: ReturnType<typeof setup>) => void, ContestStatus | undefined, string | null]>([
    ['claims are open and it has room', () => undefined, undefined, null],
    ['it holds all the boxes it may', (context) => { context.squares.addBox(context.contest.id, context.alice.id, 9, 9); }, undefined, 'SQUARES_BOX_LIMIT_REACHED'],
    ['the numbers are drawn', (context) => { context.drawInOrder(); }, undefined, 'SQUARES_CLAIMING_CLOSED'],
    ['the Game has locked', (context) => { context.setNow(KICKOFF); }, undefined, 'SQUARES_CLAIMING_CLOSED'],
    ['the contest is not open', () => undefined, ContestStatus.ACTIVE, 'SQUARES_CLAIMING_CLOSED'],
  ])('answers the claim of an empty box as the board said it would when %s', async (_when, arrange, status, expected) => {
    const context = setup({ maxSquaresPerEntry: 1, status });
    arrange(context);
    const alice = context.actor('Alice');

    const said = (await context.service.getBoard(context.contest.id, alice)).entries.find((entry) => entry.contestEntryId === context.alice.id)?.claimRefusal;
    const refusedWith = await context.service.claim(context.contest.id, 0, 0, context.alice.id, alice).then((): unknown => null, (error: unknown): unknown => (error instanceof CodedError ? error.code : error));

    expect(said).toBe(expected);
    expect(refusedWith).toBe(expected);
  });

  it('refuses a box someone already holds', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.bob.id, 4, 4);
    await expectRefused(context.service.claim(context.contest.id, 4, 4, context.alice.id, context.actor('Alice')), 'SQUARES_BOX_TAKEN');
  });

  it('refuses a claim past the contest\'s box limit per entry', async () => {
    const context = setup({ maxSquaresPerEntry: 2 });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.squares.addBox(context.contest.id, context.alice.id, 0, 1);
    await expectRefused(context.service.claim(context.contest.id, 0, 2, context.alice.id, context.actor('Alice')), 'SQUARES_BOX_LIMIT_REACHED');
    expect(context.squares.boxesOf(context.contest.id)).toHaveLength(2);
  });

  it('says on the board why each entry cannot claim another box: at the limit until one is cleared, and closed for every entry once claiming is', async () => {
    const context = setup({ maxSquaresPerEntry: 2 });
    const refusals = (board: { entries: { entryName: string; claimRefusal: string | null }[] }) => Object.fromEntries(board.entries.map((entry) => [entry.entryName, entry.claimRefusal]));
    const alice = context.actor('Alice');

    expect(refusals(await context.service.claim(context.contest.id, 0, 0, context.alice.id, alice))).toEqual({ Alice: null, Bob: null });
    // Told in the claim's own answer, the same whoever reads the board.
    expect(refusals(await context.service.claim(context.contest.id, 0, 1, context.alice.id, alice))).toEqual({ Alice: 'SQUARES_BOX_LIMIT_REACHED', Bob: null });
    expect(refusals(await context.service.getBoard(context.contest.id, context.actor('Bob')))).toEqual({ Alice: 'SQUARES_BOX_LIMIT_REACHED', Bob: null });
    await expectRefused(context.service.claim(context.contest.id, 0, 2, context.alice.id, alice), 'SQUARES_BOX_LIMIT_REACHED');
    expect(refusals(await context.service.clear(context.contest.id, 0, 1, alice))).toEqual({ Alice: null, Bob: null });

    context.setNow(KICKOFF);
    expect(refusals(await context.service.getBoard(context.contest.id, alice))).toEqual({ Alice: 'SQUARES_CLAIMING_CLOSED', Bob: 'SQUARES_CLAIMING_CLOSED' });
  });

  it('names the limit as one box when an entry may hold only one', async () => {
    const context = setup({ maxSquaresPerEntry: 1 });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);

    await expect(context.service.claim(context.contest.id, 0, 1, context.alice.id, context.actor('Alice')))
      .rejects.toThrow('An entry can hold 1 box in this contest, and this one has them all.');
  });

  it('lets a member clear their own box but not another squad\'s', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 1, 1);
    context.squares.addBox(context.contest.id, context.bob.id, 2, 2);
    await expectRefused(context.service.clear(context.contest.id, 2, 2, context.actor('Alice')), 'ENTRY_ACCESS_DENIED');
    await context.service.clear(context.contest.id, 1, 1, context.actor('Alice'));
    expect(context.squares.boxesOf(context.contest.id).map((box) => box.contestEntryId)).toEqual([context.bob.id]);
  });

  it('refuses clearing a box nobody holds', async () => {
    const context = setup();
    await expectRefused(context.service.clear(context.contest.id, 5, 5, context.actor('Carol')), 'SQUARES_BOX_NOT_CLAIMED');
  });

  it('closes claiming at the game\'s kickoff time, even before the game is marked under way', async () => {
    const context = setup();
    context.setNow(later(KICKOFF, 0.1));
    await expectRefused(context.service.claim(context.contest.id, 0, 0, context.alice.id, context.actor('Alice')), 'SQUARES_CLAIMING_CLOSED');
    expect((await context.service.getBoard(context.contest.id, context.actor('Alice'))).claimsOpen).toBe(false);
  });

  it('answers a claim or a clear with the board after one contest read, and reads the grid only after the write', async () => {
    const context = setup();
    const contestReads = jest.spyOn(context.repos.contests, 'findWithDrawById');
    const boxReads = jest.spyOn(context.repos.squares, 'findSquares');
    const claimed = await context.service.claim(context.contest.id, 2, 3, context.alice.id, context.actor('Alice'));
    expect(claimed.boxes.map((box) => [box.rowIndex, box.columnIndex])).toEqual([[2, 3]]);
    const cleared = await context.service.clear(context.contest.id, 2, 3, context.actor('Alice'));
    expect(cleared.boxes).toEqual([]);

    expect(contestReads).toHaveBeenCalledTimes(2);
    expect(boxReads).toHaveBeenCalledTimes(2);
  });

  it('names a box claimed for an entry made after the claim\'s load, as the entries are read with the boxes after it', async () => {
    const context = setup();
    const claim = context.repos.squares.claim.bind(context.repos.squares);
    jest.spyOn(context.repos.squares, 'claim').mockImplementation(async (input) => {
      context.world.entries.set('entry-erin', { ...context.alice, id: 'entry-erin', entryNumber: 2, name: 'Erin' });
      context.squares.addBox(context.contest.id, 'entry-erin', 9, 9);
      return claim(input);
    });

    const board = await context.service.claim(context.contest.id, 2, 3, context.alice.id, context.actor('Alice'));

    expect(board.boxes.find((box) => box.contestEntryId === 'entry-erin')?.entryName).toBe('Erin');
    expect(board.entries.map((entry) => entry.entryName)).toContain('Erin');
  });

  it('states whom each viewer claims for: their own entry, else the grid\'s first for a commissioner, else none (#4683)', async () => {
    const context = setup();
    const carol = context.actor('Carol');
    const opensOn = async (actor: SquaresActor) => (await context.service.getBoard(context.contest.id, actor)).claimOpensOnEntryId;

    // A member with an entry claims for it, not for the grid's first (Alice's).
    expect(await opensOn(context.actor('Bob'))).toBe(context.bob.id);
    // A commissioner with no entry starts on the grid's first; a member with none is offered none.
    expect(await opensOn(carol)).toBe(context.alice.id);
    const dana = context.world.addUser({ email: 'dana@example.com' });
    context.world.addMember(context.contest.leagueId, dana.id);
    expect(await opensOn({ userId: dana.id, isRootAdmin: false })).toBeNull();

    // With an entry of their own, a commissioner starts there, on a claim's answer too.
    const squad = context.world.addSquad(context.contest.leagueId, 'Carol\'s Squares');
    context.world.addSquadMember(squad.id, carol.userId);
    context.world.entries.set('entry-carol', { ...context.bob, id: 'entry-carol', squadId: squad.id, name: 'Carol' });
    expect(await opensOn(carol)).toBe('entry-carol');
    expect((await context.service.claim(context.contest.id, 0, 0, context.bob.id, carol)).claimOpensOnEntryId).toBe('entry-carol');
  });

  it('hides a draft contest from members, as if it did not exist, but shows it to the commissioner', async () => {
    const context = setup({ status: ContestStatus.DRAFT });
    await expectRefused(context.service.getBoard(context.contest.id, context.actor('Alice')), 'CONTEST_NOT_FOUND');
    await expect(context.service.getBoard(context.contest.id, context.actor('Carol'))).resolves.toMatchObject({ claimsOpen: false });
  });
});

describe('SquaresService: when the board is read again (#4400)', () => {
  const halfAMinuteAfter = (when: Date) => new Date(when.getTime() + 30_000);

  it('is 30 seconds on while boxes can be claimed, on the read, a claim and a clear alike, and the lock when that comes sooner', async () => {
    const context = setup();
    const alice = context.actor('Alice');
    const now = later(KICKOFF, -24);

    const answers = [
      await context.service.getBoard(context.contest.id, alice),
      await context.service.claim(context.contest.id, 0, 0, context.alice.id, alice),
      await context.service.clear(context.contest.id, 0, 0, alice),
    ];
    expect(answers.map((board) => board.times)).toEqual(answers.map(() => ({ answeredAt: now, checkAgainAt: halfAMinuteAfter(now) })));

    context.setNow(new Date(KICKOFF.getTime() - 10_000));
    expect((await context.service.getBoard(context.contest.id, alice)).times.checkAgainAt).toEqual(KICKOFF);
  });

  it('waits for the lock once the numbers are drawn, then is 30 seconds on until the contest is live and while the game is played', async () => {
    const context = setup();
    const againAt = async () => (await context.service.getBoard(context.contest.id, context.actor('Alice'))).times.checkAgainAt;
    context.drawInOrder();
    expect(await againAt()).toEqual(KICKOFF);

    context.setNow(KICKOFF);
    expect(await againAt()).toEqual(halfAMinuteAfter(KICKOFF));

    context.world.contests.set(context.contest.id, { ...expectDefined(context.world.contests.get(context.contest.id)), status: ContestStatus.ACTIVE });
    context.setNow(later(KICKOFF, 1));
    expect(await againAt()).toEqual(halfAMinuteAfter(later(KICKOFF, 1)));
  });

  it('is null once the contest is final, whose board no longer changes', async () => {
    const context = setup({ status: ContestStatus.COMPLETED });

    expect((await context.service.getBoard(context.contest.id, context.actor('Alice'))).times.checkAgainAt).toBeNull();
  });
});

describe('SquaresService reading the board', () => {
  it('names every scoring moment of the game before any is played, only the last of them the final one', async () => {
    const context = setup();

    expect((await context.service.getBoard(context.contest.id, context.actor('Alice'))).scoringMoments).toEqual([
      { periodNumber: 1, isFinal: false }, { periodNumber: 2, isFinal: false }, { periodNumber: 3, isFinal: false }, { periodNumber: 4, isFinal: true },
    ]);
  });

  it('reads the grid\'s one Game by its id and only its two teams\' field rows, naming the teams, however many games the event has', async () => {
    const context = setup();
    context.games.addGame(context.superBowl.id, 2, KICKOFF);
    const gameReads = jest.spyOn(context.repos.matches, 'findResultsByGameIds');
    const fieldReads = jest.spyOn(context.repos.field, 'findByIds');
    const board = await context.service.getBoard(context.contest.id, context.actor('Alice'));

    expect(board.match.id).toBe(context.game.id);
    expect(board.game.id).toBe(context.gameId);
    // Side 1, the away team, runs down the side; side 2, the home team, across the top.
    expect([board.rowTeamName, board.columnTeamName]).toEqual(['Away 1', 'Home 1']);
    expect(gameReads.mock.calls).toEqual([[[context.gameId]]]);
    const teams = homeAwayOf(context.game);
    // Its two sides' field rows, side 1 (away) first.
    expect(fieldReads.mock.calls).toEqual([[[teams.awaySportEventParticipantId, teams.homeSportEventParticipantId]]]);
  });

  it('fails as a fault (a 500) on a board whose game is not one of its contest\'s event, a broken setup', async () => {
    const context = setup();
    const otherEvent = context.world.addSportEvent({ name: 'Pro Bowl', startDate: KICKOFF, sport: Sport.FOOTBALL });
    context.updateGame({ sportEventId: otherEvent.id });
    await expect(context.service.getBoard(context.contest.id, context.actor('Alice'))).rejects.toThrow(/does not have a usable roster size, pick count or rules/);
  });
});

describe('SquaresService drawing the numbers', () => {
  it('shuffles 0 to 9 along each side, submits every entry holding a box, and closes claiming', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    const board = await context.service.draw(context.contest.id, context.actor('Carol'));
    const digits = expectDefined(board.digits ?? undefined);
    expect([...digits.rowDigits].sort((left, right) => left - right)).toEqual(IN_ORDER);
    expect([...digits.columnDigits].sort((left, right) => left - right)).toEqual(IN_ORDER);
    expect(board.claimsOpen).toBe(false);
    expect(board.drawOpen).toBe(false);
    expect(context.entryStatus(context.alice)).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.entryStatus(context.bob)).toBe(ContestEntryStatus.DRAFT);
    await expectRefused(context.service.claim(context.contest.id, 1, 1, context.alice.id, context.actor('Alice')), 'SQUARES_CLAIMING_CLOSED');
  });

  it('draws the same digits from the same seed, so a draw can be replayed', async () => {
    const first = setup();
    const second = setup();
    const one = await first.service.draw(first.contest.id, first.actor('Carol'));
    const two = await second.service.draw(second.contest.id, second.actor('Carol'));
    expect(one.digits?.rowDigits).toEqual(two.digits?.rowDigits);
    expect(one.digits?.columnDigits).toEqual(two.digits?.columnDigits);
  });

  it('refuses a second draw, keeping the first draw\'s digits', async () => {
    const context = setup();
    const first = await context.service.draw(context.contest.id, context.actor('Carol'));
    await expectRefused(context.service.draw(context.contest.id, context.actor('Carol')), 'SQUARES_ALREADY_DRAWN');
    expect(context.squares.draws.get(context.contest.id)?.rowDigits).toEqual(first.digits?.rowDigits);
  });

  it('asks for the entries\' receipts once, with the drawn board, and not for a refused second draw', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    const board = await context.service.draw(context.contest.id, context.actor('Carol'));
    await expectRefused(context.service.draw(context.contest.id, context.actor('Carol')), 'SQUARES_ALREADY_DRAWN');

    expect(context.receipts.map((drawn) => drawn.board)).toEqual([board]);
    expect(context.receipts[0].board.digits).not.toBeNull();
  });

  it('hands the receipts the contest\'s entries it already loaded and its event\'s id, so they are not read again', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    await context.service.draw(context.contest.id, context.actor('Carol'));

    const [drawn] = context.receipts;
    expect(drawn.entries.map((entry) => entry.id).sort()).toEqual([context.alice.id, context.bob.id]);
    expect(drawn.sportEventId).toBe(context.superBowl.id);
  });

  it('answers a draw reading the contest once, taking the boxes as drawn from the draw itself, and the entries once after it with their team names for the receipts, its drawn digits those the draw stored', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    const contestReads = jest.spyOn(context.repos.contests, 'findWithDrawById');
    const entryReads = jest.spyOn(context.repos.entries, 'findNamesByContest');
    const receiptEntryReads = jest.spyOn(context.repos.entriesWithSquads, 'findNamesByContestWithSquad');
    const boxReads = jest.spyOn(context.repos.squares, 'findSquares');
    const board = await context.service.draw(context.contest.id, context.actor('Carol'));

    expect(contestReads).toHaveBeenCalledTimes(1);
    expect(entryReads).not.toHaveBeenCalled();
    expect(receiptEntryReads).toHaveBeenCalledTimes(1);
    expect(boxReads).not.toHaveBeenCalled();
    const stored = expectDefined(context.squares.draws.get(context.contest.id));
    expect(board.digits).toMatchObject({ seed: stored.seed, rowDigits: stored.rowDigits, columnDigits: stored.columnDigits, drawnAt: stored.drawnAt });
    expect(board.boxes).toEqual([{ rowIndex: 0, columnIndex: 0, contestEntryId: context.alice.id, entryName: 'Alice' }]);
  });

  it('shows on the board and sends a receipt for a box a new entry claimed between the draw\'s load and the draw itself, and none for a box cleared then', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.squares.addBox(context.contest.id, context.bob.id, 1, 1);
    const recordDraw = context.repos.squares.recordDraw.bind(context.repos.squares);
    jest.spyOn(context.repos.squares, 'recordDraw').mockImplementation(async (write) => {
      // Between the load and the draw's lock: Dana's new entry claims a box and Bob clears his.
      const dana: ContestEntry = { ...context.alice, id: 'entry-dana', squadId: expectDefined(context.world.entries.get(context.bob.id)).squadId, entryNumber: 2, name: 'Dana' };
      context.world.entries.set(dana.id, dana);
      context.squares.addBox(context.contest.id, dana.id, 2, 2);
      await context.repos.squares.clear({ contestId: context.contest.id, contestEntryId: context.bob.id, rowIndex: 1, columnIndex: 1 });
      return recordDraw(write);
    });

    const board = await context.service.draw(context.contest.id, context.actor('Carol'));

    expect(board.boxes.map((box) => [box.entryName, box.rowIndex])).toEqual([['Alice', 0], ['Dana', 2]]);
    expect(board.entries.map((entry) => entry.entryName)).toContain('Dana');
    const [drawn] = context.receipts;
    expect(drawn.board.boxes.map((box) => box.contestEntryId)).toEqual([context.alice.id, 'entry-dana']);
    expect(drawn.entries.map((entry) => entry.id)).toContain('entry-dana');
  });

  it('still draws once the game is under way, until the first quarter\'s score is in', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.setNow(later(KICKOFF, 0.2));
    context.updateGame({ status: MatchStatus.IN_PROGRESS });
    expect((await context.service.getBoard(context.contest.id, context.actor('Carol'))).drawOpen).toBe(true);
    context.updateGame({ periodScores: [period(1, 7, 0)] });
    await expectRefused(context.service.draw(context.contest.id, context.actor('Carol')), 'SQUARES_DRAW_CLOSED');
    expect(context.squares.draws.has(context.contest.id)).toBe(false);
  });

  it('shows each scored quarter\'s winning box on the board as soon as its score is in', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.IN_PROGRESS, periodScores: [period(1, 7, 0), period(2, 7, 3)] });
    const board = await context.service.getBoard(context.contest.id, context.actor('Bob'));
    expect(board.winners.map((winner) => [winner.periodNumber, winner.entryName])).toEqual([[1, 'Alice'], [2, null]]);
  });
});

/**
 * The automatic draw as the app runs it (#1773): the sweep queues a DRAW_SQUARES_BOARD job per due
 * board, and a runner draws each through the service. The sweep reads the board's time from `now`;
 * the jobs are due at once by the real clock.
 */
function autoDraws(context: ReturnType<typeof setup>, now: () => Date, service: Pick<SquaresService, 'drawWhenDue'> = context.service) {
  const jobRows = inMemoryBackgroundJobs();
  const scheduler = runnableSweep((sweeps) => new SquaresAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    squares: context.repos.squares,
    jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.SQUARES_AUTO_DRAW),
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now,
  }));
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(), unitOfWork: passThroughUnitOfWork, jobs: jobRows, handlers: jobHandlers({ DRAW_SQUARES_BOARD: drawSquaresBoardJobHandler(service) }), logger: fakeLogger() });
  const drawJobs = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.DRAW_SQUARES_BOARD);
  return { scheduler, jobRows, drawJobs, runJobs: () => runner.drain() };
}

describe('SquaresService drawing the numbers automatically', () => {
  /** Fills every box but the last one (row 9, column 9) for Alice. */
  const fillAllButLast = (context: ReturnType<typeof setup>) => {
    for (let row = 0; row < 10; row += 1) {
      for (let column = 0; column < 10; column += 1) {
        if (row !== 9 || column !== 9) context.squares.addBox(context.contest.id, context.alice.id, row, column);
      }
    }
  };

  it('draws the numbers the moment a claim fills the last empty box, as nobody\'s draw, and sends the receipts once', async () => {
    const context = setup({ maxSquaresPerEntry: 100 });
    fillAllButLast(context);

    const board = await context.service.claim(context.contest.id, 9, 9, context.alice.id, context.actor('Alice'));

    expect(board.boxes).toHaveLength(100);
    expect(board.digits).not.toBeNull();
    expect(board.claimsOpen).toBe(false);
    expect(board.drawOpen).toBe(false);
    expect(context.squares.draws.get(context.contest.id)).toMatchObject({ drawnByUserId: null });
    expect(context.entryStatus(context.alice)).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.receipts.map((drawn) => drawn.board)).toEqual([board]);
  });

  it('keeps a claim that filled the board when its draw then fails, and the next sweep draws the full board long before kickoff', async () => {
    const context = setup({ maxSquaresPerEntry: 100 });
    fillAllButLast(context);
    const recordDraw = context.repos.squares.recordDraw.bind(context.repos.squares);
    const failing = jest.spyOn(context.repos.squares, 'recordDraw').mockRejectedValueOnce(new Error('database went away'));

    const board = await context.service.claim(context.contest.id, 9, 9, context.alice.id, context.actor('Alice'));

    expect(board.boxes).toHaveLength(100);
    expect(board.digits).toBeNull();
    expect(context.receipts).toEqual([]);

    failing.mockImplementation(recordDraw);
    const draws = autoDraws(context, () => later(KICKOFF, -24));
    await draws.scheduler.runSweep();
    await draws.runJobs();

    expect(context.squares.draws.get(context.contest.id)).toMatchObject({ drawnByUserId: null });
    expect(context.receipts).toHaveLength(1);
  });

  it('answers the filling claim with the drawn board when the draw is recorded but its receipts fail', async () => {
    const context = setup({ maxSquaresPerEntry: 100 });
    fillAllButLast(context);
    const service = calledVia(new SquaresService({
      ...context.serviceDeps,
      receipts: { squaresDrawn: async () => { throw new Error('mail queue down'); } },
    }), viaMemberRequest);

    const board = await service.claim(context.contest.id, 9, 9, context.alice.id, context.actor('Alice'));

    expect(board.digits).toMatchObject({ contestId: context.contest.id, drawnByUserId: null });
    expect(board.claimsOpen).toBe(false);
  });

  it('leaves the numbers undrawn after a claim while any box is still empty', async () => {
    const context = setup();
    const board = await context.service.claim(context.contest.id, 0, 0, context.alice.id, context.actor('Alice'));
    expect(board.digits).toBeNull();
    expect(context.squares.draws.has(context.contest.id)).toBe(false);
    expect(context.receipts).toEqual([]);
  });

  it('answers the claim that filled the board with the commissioner\'s digits when their draw landed first, sending no second receipt', async () => {
    const context = setup({ maxSquaresPerEntry: 100 });
    fillAllButLast(context);
    const claim = context.repos.squares.claim.bind(context.repos.squares);
    jest.spyOn(context.repos.squares, 'claim').mockImplementation(async (input) => {
      const result = await claim(input);
      // The commissioner's draw lands between the claim and the automatic draw.
      context.drawInOrder();
      return result;
    });

    const board = await context.service.claim(context.contest.id, 9, 9, context.alice.id, context.actor('Alice'));

    expect(board.digits?.rowDigits).toEqual(IN_ORDER);
    expect(context.receipts).toEqual([]);
  });

  it('draws the numbers at the Game\'s lock on a board that is not full (#3078)', async () => {
    const context = setup();
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.setNow(KICKOFF);

    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('drawn');

    expect(context.squares.draws.get(context.contest.id)).toMatchObject({ drawnByUserId: null });
    expect(context.entryStatus(context.alice)).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.receipts).toHaveLength(1);
    await expectRefused(context.service.claim(context.contest.id, 1, 1, context.alice.id, context.actor('Alice')), 'SQUARES_CLAIMING_CLOSED');
    await expectRefused(context.service.clear(context.contest.id, 0, 0, context.actor('Carol')), 'SQUARES_CLAIMING_CLOSED');
  });

  it('draws nothing while the Game\'s lock is still ahead, however close', async () => {
    const context = setup();
    context.setNow(new Date(KICKOFF.getTime() - 1000));
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('notDue');
    expect(context.squares.draws.has(context.contest.id)).toBe(false);
  });

  it('follows a kickoff moved later before the lock, drawing nothing until the new lock', async () => {
    const context = setup();
    const moved = later(KICKOFF, 2);
    context.updateGame({ scheduledDate: moved });
    context.setNow(KICKOFF);
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('notDue');
    context.setNow(moved);
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('drawn');
  });

  it('locks a game postponed with no new date at its old lock: claims close and the numbers draw, as the lock is never cleared (#3078, #2701 reversed)', async () => {
    const context = setup();
    await context.service.claim(context.contest.id, 0, 0, context.alice.id, context.actor('Alice'));
    context.updateGame({ status: MatchStatus.POSTPONED });
    context.setNow(later(KICKOFF, 2));

    await expect(context.repos.squares.findDueForAutoDraw(later(KICKOFF, 2))).resolves.toEqual([context.contest.id]);
    expect((await context.service.getBoard(context.contest.id, context.actor('Alice'))).claimsOpen).toBe(false);
    await expectRefused(context.service.claim(context.contest.id, 1, 1, context.alice.id, context.actor('Alice')), 'SQUARES_CLAIMING_CLOSED');
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('drawn');

    // A new date sent after the lock passed moves nothing: the lock stays where it froze.
    context.updateGame({ scheduledDate: later(KICKOFF, 48) });
    expect(expectDefined(context.games.matches.get(context.game.id)).games.find((each) => each.gameNumber === 1)?.locksAt).toEqual(KICKOFF);
  });

  it('draws a game postponed before its lock at that lock, as a scheduled one', async () => {
    const context = setup();
    context.updateGame({ status: MatchStatus.POSTPONED });
    context.setNow(KICKOFF);

    await expect(context.repos.squares.findDueForAutoDraw(KICKOFF)).resolves.toEqual([context.contest.id]);
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('drawn');
  });

  it('does nothing after the commissioner drew early, keeping their digits and sending no second receipt', async () => {
    const context = setup();
    const manual = await context.service.draw(context.contest.id, context.actor('Carol'));
    context.setNow(KICKOFF);

    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('alreadyDrawn');

    expect(context.squares.draws.get(context.contest.id)?.rowDigits).toEqual(manual.digits?.rowDigits);
    expect(context.squares.draws.get(context.contest.id)?.drawnByUserId).toBe(context.actor('Carol').userId);
    expect(context.receipts).toHaveLength(1);
  });

  it('treats a commissioner\'s draw landing between its read and its write as already drawn, sending no receipt', async () => {
    const context = setup();
    context.setNow(KICKOFF);
    const recordDraw = context.repos.squares.recordDraw.bind(context.repos.squares);
    jest.spyOn(context.repos.squares, 'recordDraw').mockImplementation(async (write) => {
      context.drawInOrder();
      return recordDraw(write);
    });

    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('alreadyDrawn');
    expect(context.squares.draws.get(context.contest.id)?.rowDigits).toEqual(IN_ORDER);
    expect(context.receipts).toEqual([]);
  });

  it('draws nothing once the first quarter\'s score is in, nor for a contest still in draft', async () => {
    const scored = setup({ status: ContestStatus.ACTIVE });
    scored.setNow(later(KICKOFF, 0.5));
    scored.updateGame({ status: MatchStatus.IN_PROGRESS, periodScores: [period(1, 7, 0)] });
    await expect(scored.service.drawWhenDue(scored.contest.id)).resolves.toBe('closed');
    expect(scored.squares.draws.has(scored.contest.id)).toBe(false);

    const draft = setup({ status: ContestStatus.DRAFT });
    draft.setNow(KICKOFF);
    await expect(draft.service.drawWhenDue(draft.contest.id)).resolves.toBe('closed');
    expect(draft.squares.draws.has(draft.contest.id)).toBe(false);
  });

  it('still draws a board left undrawn past kickoff, once the game is under way, until the first quarter\'s score is in', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.setNow(later(KICKOFF, 0.2));
    context.updateGame({ status: MatchStatus.IN_PROGRESS });
    await expect(context.service.drawWhenDue(context.contest.id)).resolves.toBe('drawn');
  });
});

describe('SquaresAutoDrawScheduler', () => {
  /** Another squares contest in the same league and world, on a game of its own kicking off then. */
  const addSquaresContest = (context: ReturnType<typeof setup>, kickoff: Date, matchNumber: number) => {
    const game = context.games.addGame(context.superBowl.id, matchNumber, kickoff);
    const contest = context.world.addContest(context.contest.leagueId, {
      name: `Squares ${matchNumber}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.SQUARES,
      sportEventIds: [context.superBowl.id],
      squaresGame: squaresGameOf(game.id),
    });
    context.world.addConfiguration(contest.id, {
      rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 },
    });
    return contest;
  };

  it('queues one draw job per board whose Game\'s lock has passed, and a board whose draw throws holds up none of the others', async () => {
    const context = setup();
    const failing = addSquaresContest(context, KICKOFF, 2);
    const notDue = addSquaresContest(context, later(KICKOFF, 3), 3);
    const now = KICKOFF;
    context.setNow(now);
    const recordDraw = context.repos.squares.recordDraw.bind(context.repos.squares);
    jest.spyOn(context.repos.squares, 'recordDraw').mockImplementation(async (write) => {
      if (write.contestId === failing.id) throw new Error('database went away');
      return recordDraw(write);
    });
    const draws = autoDraws(context, () => now);

    await draws.scheduler.runSweep();
    expect(new Set(draws.drawJobs().map((job) => DrawSquaresBoardJobPayloadSchema.parse(job.payload).contestId))).toEqual(new Set([context.contest.id, failing.id]));
    expect(draws.drawJobs()).toHaveLength(2);
    expect(context.squares.draws.size).toBe(0);
    await draws.runJobs();

    expect(context.squares.draws.has(context.contest.id)).toBe(true);
    expect(context.squares.draws.has(failing.id)).toBe(false);
    expect(context.squares.draws.has(notDue.id)).toBe(false);
    expect(context.receipts.map((drawn) => drawn.board.contest.id)).toEqual([context.contest.id]);
    const byContest = new Map(draws.drawJobs().map((job) => [DrawSquaresBoardJobPayloadSchema.parse(job.payload).contestId, job]));
    expect(byContest.get(context.contest.id)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 });
    // The sweep is the retry: the throwing board's job fails for good, with no runner retry.
    expect(byContest.get(failing.id)).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, lastError: 'The squares draw failed: database went away' });
  });

  it('queues no second job for a board whose job has not run yet, and a fresh one for a board still due after its job failed', async () => {
    const context = setup();
    context.setNow(KICKOFF);
    let fails = true;
    const draws = autoDraws(context, () => KICKOFF, {
      drawWhenDue: (contestId) => (fails ? Promise.reject(new Error('database went away')) : context.service.drawWhenDue(contestId)),
    });

    await draws.scheduler.runSweep();
    await draws.scheduler.runSweep();
    expect(draws.drawJobs()).toHaveLength(1);

    await draws.runJobs();
    await draws.scheduler.runSweep();
    expect(draws.drawJobs().map((job) => job.status)).toEqual([BackgroundJobStatus.FAILED, BackgroundJobStatus.QUEUED]);
    fails = false;
    await draws.runJobs();
    expect(context.squares.draws.has(context.contest.id)).toBe(true);
    expect(context.receipts).toHaveLength(1);
  });

  it('leaves no job row for a board drawn by hand between the sweep and its job, and sends no second receipt', async () => {
    const context = setup();
    context.setNow(KICKOFF);
    const draws = autoDraws(context, () => KICKOFF);

    await draws.scheduler.runSweep();
    await context.service.draw(context.contest.id, context.actor('Carol'));
    await draws.runJobs();

    expect(draws.drawJobs()).toEqual([]);
    expect(context.receipts).toHaveLength(1);
  });

  it('queues nothing when no board is due, and none for a board whose first quarter is scored with no numbers drawn', async () => {
    const context = setup();
    const draws = autoDraws(context, () => later(KICKOFF, -1));
    await draws.scheduler.runSweep();
    expect(draws.drawJobs()).toEqual([]);

    const scored = setup({ status: ContestStatus.ACTIVE });
    scored.setNow(later(KICKOFF, 0.5));
    scored.updateGame({ status: MatchStatus.IN_PROGRESS, periodScores: [period(1, 7, 0)] });
    const scoredDraws = autoDraws(scored, () => later(KICKOFF, 0.5));
    await scoredDraws.scheduler.runSweep();
    expect(scoredDraws.drawJobs()).toEqual([]);
  });

  it('keeps a held-back row for a board whose draw closed between the sweep and its job', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.setNow(KICKOFF);
    const draws = autoDraws(context, () => KICKOFF);

    await draws.scheduler.runSweep();
    context.updateGame({ status: MatchStatus.IN_PROGRESS, periodScores: [period(1, 7, 0)] });
    await draws.runJobs();

    expect(draws.drawJobs()).toEqual([expect.objectContaining({ status: BackgroundJobStatus.SUCCEEDED, changedCount: 0, errorType: JobErrorType.CHECK_FAILED, result: { outcome: 'closed' } })]);
  });

  it('sweeps on its timer once started, by the clock\'s time, and stops sweeping once stopped', async () => {
    jest.useFakeTimers({ now: KICKOFF });
    try {
      const context = setup();
      context.setNow(KICKOFF);
      const reads = jest.spyOn(context.repos.squares, 'findDueForAutoDraw');
      const jobRows = inMemoryBackgroundJobs();
      const scheduler = runnableSweep((sweeps) => new SquaresAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps, now: () => new Date(),
        unitOfWork: passThroughUnitOfWork,
        squares: context.repos.squares,
        jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.SQUARES_AUTO_DRAW),
        jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
      }));

      scheduler.start();
      await jest.advanceTimersByTimeAsync(60 * 1000);
      const swept = new Date(KICKOFF.getTime() + firstRunAfterMsOf(JobLockKey.SQUARES_AUTO_DRAW, TEST_TUNING.checkEvery.fastMs));
      expect(reads).toHaveBeenCalledWith(swept);
      expect(jobRows.rows.map((row) => row.payload)).toEqual([{ contestId: context.contest.id }]);

      scheduler.stop();
      const sweeps = reads.mock.calls.length;
      await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(reads).toHaveBeenCalledTimes(sweeps);
    } finally {
      jest.useRealTimers();
    }
  });

  it('runs nothing on a task that does not hold the sweep\'s lock', async () => {
    const context = setup();
    context.setNow(KICKOFF);
    const jobRows = inMemoryBackgroundJobs();
    const scheduler = runnableSweep((sweeps) => new SquaresAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps,
      unitOfWork: passThroughUnitOfWork,
      squares: context.repos.squares,
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.SQUARES_AUTO_DRAW),
      jobLock: { runExclusive: async () => false },
      now: () => KICKOFF,
    }));

    await scheduler.runSweep();

    expect(jobRows.rows).toEqual([]);
  });

  it('asks only for released boards not yet drawn whose Game\'s lock has passed, or whose board is full, never by the feed\'s status', async () => {
    const context = setup();
    const drawn = addSquaresContest(context, KICKOFF, 2);
    context.squares.putDraw({ contestId: drawn.id, seed: 'seed', rowDigits: IN_ORDER, columnDigits: IN_ORDER, drawnByUserId: null, drawnAt: T0 });
    const draft = addSquaresContest(context, KICKOFF, 3);
    context.world.contests.set(draft.id, { ...draft, status: ContestStatus.DRAFT });
    const underWay = addSquaresContest(context, later(KICKOFF, 5), 4);
    const underWayGame = expectDefined([...context.games.matches.values()].find((game) => game.matchNumber === 4));
    context.games.putMatches([withHomeAway(underWayGame, { status: MatchStatus.IN_PROGRESS })]);
    const before = new Date(KICKOFF.getTime() - 1);

    await expect(context.repos.squares.findDueForAutoDraw(before)).resolves.toEqual([]);
    const full = addSquaresContest(context, later(KICKOFF, 24), 5);
    for (let cell = 0; cell < 100; cell += 1) context.squares.addBox(full.id, context.alice.id, Math.floor(cell / 10), cell % 10);
    await expect(context.repos.squares.findDueForAutoDraw(before)).resolves.toEqual([full.id]);
    for (let cell = 0; cell < 100; cell += 1) context.squares.boxes.delete(`${full.id}:${Math.floor(cell / 10)}:${cell % 10}`);
    await expect(context.repos.squares.findDueForAutoDraw(KICKOFF)).resolves.toEqual([context.contest.id]);
    await expect(context.repos.squares.findDueForAutoDraw(later(KICKOFF, 5))).resolves.toEqual([context.contest.id, underWay.id]);
  });
});

describe('The board and settlement read the contest\'s chosen Game by its id, never its match\'s first Game', () => {
  /**
   * No seeded slot takes squares on a series (a database check holds squares to single-game
   * slots), so no wrong result is reachable on real data; the positional read is what is under
   * test. The test match is made one of several Games: Game 1 won 21-14 by side 1, Game 2 still to play, and
   * Game 3, the contest's, under way or over with quarters of its own. The contest is moved to
   * Game 3; a second pool plays Game 4, still to come.
   */
  function onGameThree(gameThree: { status: MatchStatus; periods: readonly PeriodPoints[] }) {
    const context = setup({ status: ContestStatus.ACTIVE });
    const match = expectDefined(context.games.matches.get(context.game.id));
    const series: SportEventRoundMatchResults = {
      ...match,
      slot: { ...match.slot, seriesGames: 7 },
      games: [
        gameOf({ of: match, gameNumber: 1, status: MatchStatus.COMPLETED, periods: [[7, 0], [7, 7], [0, 7], [7, 0]] }),
        gameOf({ of: match, gameNumber: 2, status: MatchStatus.SCHEDULED, periods: [] }),
        gameOf({ of: match, gameNumber: 3, ...gameThree }),
        gameOf({ of: match, gameNumber: 4, status: MatchStatus.SCHEDULED, periods: [] }),
      ],
    };
    context.games.putMatches([series]);
    context.world.contests.set(context.contest.id, { ...context.contest, status: ContestStatus.ACTIVE, squaresGame: squaresGameOf(match.id, 3) });
    const gameFour = context.world.addContest(context.world.addLeague().id, {
      name: 'Game 4 squares', status: ContestStatus.ACTIVE, contestType: ContestType.SQUARES, sportEventIds: [context.superBowl.id], squaresGame: squaresGameOf(match.id, 4),
    });
    context.world.addConfiguration(gameFour.id, { rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } });
    context.drawInOrder();
    // Alice holds Game 3's boxes; Bob holds Game 1's.
    for (const [row, column] of [[3, 0], [3, 3], [6, 3], [9, 3]] as const) context.squares.addBox(context.contest.id, context.alice.id, row, column);
    for (const [row, column] of [[7, 0], [4, 7], [1, 4]] as const) context.squares.addBox(context.contest.id, context.bob.id, row, column);
    return { ...context, gameThreeId: squaresGameOf(match.id, 3).sportEventRoundMatchGameId, gameFour };
  }
  const gameThreeQuarters: readonly PeriodPoints[] = [[3, 0], [0, 3], [3, 0], [3, 0]];

  it('scores Game 3\'s own quarters on the board, not Game 1\'s', async () => {
    const context = onGameThree({ status: MatchStatus.IN_PROGRESS, periods: gameThreeQuarters.slice(0, 3) });
    const board = await context.service.getBoard(context.contest.id, context.actor('Alice'));

    expect(board.game.id).toBe(context.gameThreeId);
    expect(board.winners.map(({ periodNumber, rowIndex, columnIndex, entryName }) => [periodNumber, rowIndex, columnIndex, entryName])).toEqual([
      [1, 3, 0, 'Alice'], [2, 3, 3, 'Alice'], [3, 6, 3, 'Alice'],
    ]);
    expect(board.scoreLines).toEqual({ row: { periods: [3, 0, 3, 0], total: 6 }, column: { periods: [0, 3, 0, 0], total: 3 }, livePeriodNumber: 4 });
  });

  it('settles with Game 3 once it is over, while the series plays on, and leaves the pool on Game 4 open', async () => {
    const context = onGameThree({ status: MatchStatus.COMPLETED, periods: gameThreeQuarters });

    await expect(settleGame(context.settlement, context.gameThreeId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(1);

    expect(context.squares.winners.get(context.contest.id)?.map(({ periodNumber, isFinal, rowIndex, columnIndex, contestEntryId }) => [periodNumber, isFinal, rowIndex, columnIndex, contestEntryId])).toEqual([
      [1, false, 3, 0, context.alice.id], [2, false, 3, 3, context.alice.id], [3, false, 6, 3, context.alice.id], [4, true, 9, 3, context.alice.id],
    ]);
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(expectDefined(context.world.contests.get(context.gameFour.id)).status).toBe(ContestStatus.ACTIVE);
  });

  it('settles nothing for a Game not yet decided', async () => {
    const context = onGameThree({ status: MatchStatus.IN_PROGRESS, periods: gameThreeQuarters.slice(0, 3) });

    await expect(settleGame(context.settlement, context.gameThreeId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(0);
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
  });
});

describe('ContestSettlementService settling a squares contest with its game', () => {
  it('freezes each quarter\'s winner, places entries by quarters won with ties shared, and completes the contest', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    // Q1 7-0 and the final 27-20 fall in Alice's boxes; Q2 14-3 in Bob's; Q3 21-13 in nobody's.
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.alice.id, 0, 1);
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.squares.addBox(context.contest.id, context.bob.id, 3, 4);
    context.squares.addBox(context.contest.id, context.bob.id, 9, 9);
    context.drawInOrder();
    context.updateGame({
      status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20,
      periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)],
    });
    // The final's box is row 0 (away 20), column 7 (home 27): Alice's.
    const completedAt = later(KICKOFF, 4);

    await expect(settleGame(context.settlement, context.gameId, { completedAt })).resolves.toBe(1);

    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    const frozen = context.squares.winners.get(context.contest.id) ?? [];
    expect(frozen.map((winner) => [winner.periodNumber, winner.contestEntryId])).toEqual([
      [1, context.alice.id], [2, context.bob.id], [3, null], [4, context.alice.id],
    ]);
    const standings = [...context.world.standings.values()].map((standing) => [standing.contestEntryId, standing.displayPosition, standing.totalScore]);
    expect(standings).toEqual(expect.arrayContaining([[context.alice.id, '1', 2], [context.bob.id, '2', 1]]));
  });

  it('completes nothing when a contest\'s settle job runs again after the contest went Final, or names a contest that no longer exists', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });
    const job = { contestId: context.contest.id, sportEventRoundMatchGameId: context.gameId, completedAt: later(KICKOFF, 4) };
    await expect(context.settlement.settleGameContest(job)).resolves.toBe(true);

    await expect(context.settlement.settleGameContest(job)).resolves.toBe(false);
    await expect(context.settlement.settleGameContest({ ...job, contestId: 'no-such-contest' })).resolves.toBe(false);
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
  });

  it('freezes each entry\'s boxes held as its scored pick count, beside the moments it won', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.alice.id, 9, 9);
    context.squares.addBox(context.contest.id, context.bob.id, 3, 4);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });

    await settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) });

    const standings = [...context.world.standings.values()].map((standing) => [standing.contestEntryId, standing.scoredPickCount]);
    expect(standings).toEqual(expect.arrayContaining([[context.alice.id, 2], [context.bob.id, 1]]));
  });

  it('names a decided Game\'s squares contests, and says whether the Game was cancelled', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });
    await expect(context.settlement.squaresContestsToSettleOnGame(context.gameId)).resolves.toEqual({ contestIds: [context.contest.id], gameCancelled: false });

    context.updateGame({ status: MatchStatus.CANCELLED, homeScore: null, awayScore: null, periodScores: [] });
    await expect(context.settlement.squaresContestsToSettleOnGame(context.gameId)).resolves.toEqual({ contestIds: [context.contest.id], gameCancelled: true });
  });

  it('settles nothing on a decided Game for a contest that is no longer squares, or whose Game can no longer be read, leaving it ACTIVE', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });
    const job = { contestId: context.contest.id, sportEventRoundMatchGameId: context.gameId, completedAt: later(KICKOFF, 4) };

    await expect(context.settlement.settleGameContest({ ...job, sportEventRoundMatchGameId: 'no-such-game' })).resolves.toBe(false);
    context.world.contests.set(context.contest.id, withTypeDefinition({ ...expectDefined(context.world.contests.get(context.contest.id)), contestType: ContestType.PICK_EM }));
    await expect(context.settlement.settleGameContest(job)).resolves.toBe(false);
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(context.squares.winners.has(context.contest.id)).toBe(false);
  });

  it('settles a DRAFT squares contest again on nothing, whatever its Game holds (18.B)', async () => {
    const context = setup({ status: ContestStatus.DRAFT });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });

    await expect(settleCorrected(context.world, context.settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0 });
    expect(context.contestStatus()).toBe(ContestStatus.DRAFT);
    expect(context.squares.winners.has(context.contest.id)).toBe(false);
  });

  it('fails the settle of a squares contest that covers no slot to keep its standings on, leaving it ACTIVE', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });
    context.world.contests.set(context.contest.id, { ...expectDefined(context.world.contests.get(context.contest.id)), coveredSlots: [] });

    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) }))
      .rejects.toThrow('has no one entry slot to keep its settled standings on');
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
  });

  it('fails the settle of a drawn squares contest whose Game\'s slot states no periods, for good with Retry, leaving it ACTIVE with no winners written', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    const match = expectDefined(context.games.matches.get(context.game.id));
    context.updateGame({
      slot: { ...match.slot, periods: null },
      status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20,
      periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)],
    });

    const settled = settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) });

    await expect(settled).rejects.toThrow('its slot states no periods');
    await expect(settled).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(context.squares.winners.get(context.contest.id) ?? []).toEqual([]);
  });

  it('reads the event\'s games once, hands the championship finish writer the final places read once, and writes the results email, board rebuild and cup crowning jobs with the move (#1355, #1387, #1973, #2036; the year closes after its settle date, #2666)', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.bob.id, 3, 4);
    context.drawInOrder();
    context.updateGame({
      status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20,
      periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)],
    });
    const matches = context.games.matchRepo();
    const gameReads = jest.spyOn(matches, 'findResultsByGameIds');
    const standings = context.world.standingRepo();
    const standingReads = jest.spyOn(standings, 'findByContest');
    const recordContestFinishes = jest.fn<ChampionshipService['recordContestFinishes']>(async () => 0);
    const jobs = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
    const queued = jest.spyOn(jobs, 'queued');
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(),
      ...gameReadersOver(matches),
      standings,
      contests: context.world.contestRepo(),
      sportEvents: context.world.sportEventRepo(),
      squares: context.squares.repo(),
      championship: { recordContestFinishes },
      domainEvents: testDomainEvents({ queue: jobs }),
    }), viaJobHandler);
    const completedAt = later(KICKOFF, 4);

    await settleGame(settlement, context.gameId, { completedAt });

    // Once by the Game's job finding its contests, once by the contest's own job (#2691).
    expect(gameReads).toHaveBeenCalledTimes(2);
    expect(standingReads).toHaveBeenCalledTimes(1);
    // Alice holds the final's box and the first quarter's, Bob the second's.
    expect(recordContestFinishes).toHaveBeenCalledWith(expect.objectContaining({ id: context.contest.id }), [
      { squadId: context.alice.squadId, position: 1 },
      { squadId: context.bob.squadId, position: 2 },
    ]);
    expect(context.world.backgroundJobs).toEqual([{
      type: BackgroundJobType.CONTEST_SETTLED_EMAILS,
      payload: { contestId: context.contest.id },
      runAt: undefined,
      start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: `CONTEST_SETTLED_EMAILS:${context.contest.id}`,
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: context.contest.id },
    }, {
      type: BackgroundJobType.CROWN_DUE_CUPS,
      payload: { of: 'CONTEST', contestId: context.contest.id },
      runAt: undefined,
      start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: `CROWN_DUE_CUPS:CONTEST:${context.contest.id}`,
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: context.contest.id },
    }]);
    expect(queued).toHaveBeenCalledTimes(1);
  });

  it('settles a COMPLETED squares contest again on its corrected final score (18.B): the final\'s box moves to its new holder, the championship finishes are corrected, and the contest stays COMPLETED', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.bob.id, 3, 4);
    context.drawInOrder();
    const quarters = [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13)];
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [...quarters, period(4, 24, 20)] });
    const recordContestFinishes = jest.fn<ChampionshipService['recordContestFinishes']>(async () => 0);
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      ...context.deps,
      predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(),
      standings: context.world.standingRepo(),
      contests: context.world.contestRepo(),
      sportEvents: context.world.sportEventRepo(),
      squares: context.squares.repo(),
      championship: { recordContestFinishes },
      domainEvents: testDomainEvents(),
    }), viaJobHandler);
    await settleGame(settlement, context.gameId, { completedAt: later(KICKOFF, 4) });
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);

    // The final was 24-13, not 27-20: Bob's box (home 4, away 3) now holds it as well as the second quarter's.
    context.updateGame({ homeScore: 24, awayScore: 13, periodScores: [...quarters, period(4, 24, 13)] });
    const correctedAt = later(KICKOFF, 30);
    const summary = await settleCorrected(context.world, settlement, context.contest.id, { settleAt: correctedAt });

    expect(summary).toMatchObject({ slotsSettled: 1 });
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(recordContestFinishes).toHaveBeenLastCalledWith(expect.objectContaining({ id: context.contest.id, status: ContestStatus.COMPLETED }), [
      { squadId: context.bob.squadId, position: 1 },
      { squadId: context.alice.squadId, position: 2 },
    ]);
  });

  /** A squares contest settled on its Game's final, with the winners that settle saved. */
  async function settledOnItsGame() {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 27, 20)] });
    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(1);
    return { context, winners: structuredClone(context.squares.winners.get(context.contest.id)) };
  }

  it('settles nothing again on a squares contest that never settled on its Game, though its slot\'s results were corrected (18.B, #4553)', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();

    const drawReads = jest.spyOn(context.repos.contests, 'findWithDrawById');
    await expect(settleCorrected(context.world, context.settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0 });
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(context.squares.winners.has(context.contest.id)).toBe(false);
    // With no slot due, its draw and Game are never read.
    expect(drawReads).not.toHaveBeenCalled();
  });

  it('settles a settled squares contest again on nothing while its Game is no longer decided, or when it names no Game, keeping its saved winners (18.B, #4553)', async () => {
    const { context, winners } = await settledOnItsGame();
    context.updateGame({ status: MatchStatus.IN_PROGRESS });

    await expect(settleCorrected(context.world, context.settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0, yearClosed: false });
    expect(context.squares.winners.get(context.contest.id)).toEqual(winners);

    // A contest that names no Game has no game to settle again on.
    context.world.contests.set(context.contest.id, { ...expectDefined(context.world.contests.get(context.contest.id)), squaresGame: undefined });
    await expect(settleCorrected(context.world, context.settlement, context.contest.id, { settleAt: later(KICKOFF, 31) })).resolves.toMatchObject({ slotsSettled: 0 });
    expect(context.squares.winners.get(context.contest.id)).toEqual(winners);
  });

  it('settles a settled squares contest again on nothing when its decided Game can no longer be read, keeping its saved winners (18.B)', async () => {
    const { context, winners } = await settledOnItsGame();
    const { gameResults } = context.games.gameReaders();
    jest.spyOn(gameResults, 'gameResult').mockResolvedValue(null);
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(), contests: context.world.contestRepo(), squares: context.squares.repo(), championship: { recordContestFinishes: async () => 0 }, gameResults }), viaJobHandler);

    await expect(settleCorrected(context.world, settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0 });
    expect(context.squares.winners.get(context.contest.id)).toEqual(winners);
  });

  it('settles a settled squares contest again on nothing when the contest is gone by the time its draw is read, keeping its saved winners (#4553)', async () => {
    const { context, winners } = await settledOnItsGame();
    const contests = context.world.contestRepo();
    jest.spyOn(contests, 'findWithDrawById').mockResolvedValue(null);
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(), contests, squares: context.squares.repo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

    await expect(settleCorrected(context.world, settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0 });
    expect(context.squares.winners.get(context.contest.id)).toEqual(winners);
  });

  it('refuses to settle a settled squares contest again in a championship year that has begun to close, keeping its saved winners and saying so (#4017, #4553)', async () => {
    const { context, winners } = await settledOnItsGame();
    context.updateGame({ homeScore: 24, awayScore: 13, periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 13)] });
    const settlement = calledVia(new ContestSettlementService({ years: FROZEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(), contests: context.world.contestRepo(), squares: context.squares.repo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

    await expect(settleCorrected(context.world, settlement, context.contest.id, { settleAt: later(KICKOFF, 30) })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0, yearClosed: true });
    expect(context.squares.winners.get(context.contest.id)).toEqual(winners);
  });

  it('waits for every quarter\'s score when the result goes in first, then settles with all four winners once the last quarter is entered', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.bob.id, 3, 4);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20, periodScores: [period(1, 7, 0), period(2, 14, 3)] });

    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(0);
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(context.squares.winners.has(context.contest.id)).toBe(false);

    context.updateGame({ periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13)] });
    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 5) })).resolves.toBe(1);

    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect((context.squares.winners.get(context.contest.id) ?? []).map((winner) => winner.periodNumber)).toEqual([1, 2, 3, 4]);
  });

  it('settles nothing on a squares contest already Final when its Game is decided again after a correction, keeping its frozen winners for a Re-settle to move', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({
      status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20,
      periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)],
    });
    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(1);
    const frozen = context.squares.winners.get(context.contest.id);

    // The feed corrects the first quarter: the box that won it is no longer under the score.
    context.updateGame({ periodScores: [period(1, 3, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)] });

    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 6) })).resolves.toBe(0);
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(context.squares.winners.get(context.contest.id)).toEqual(frozen);
  });

  it('reads the Game once to find its squares contests and once more in each contest\'s own job, and settles each of them (#2691)', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    const second = context.world.addContest(context.world.addLeague().id, {
      name: 'Second squares',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.SQUARES,
      sportEventIds: [context.superBowl.id],
      squaresGame: squaresGameOf(context.game.id),
    });
    context.world.addConfiguration(second.id, {
      rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 },
    });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.drawInOrder();
    context.updateGame({
      status: MatchStatus.COMPLETED, homeScore: 27, awayScore: 20,
      periodScores: [period(1, 7, 0), period(2, 14, 3), period(3, 21, 13), period(4, 24, 20)],
    });
    const reads: string[] = [];
    const matches = context.games.matchRepo();
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(),
      ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(),
      ...gameReadersOver({
        ...matches,
        findResultsByGameIds: async (gameIds) => {
          reads.push(...gameIds);
          return matches.findResultsByGameIds(gameIds);
        },
      }),
      contests: context.world.contestRepo(),
      sportEvents: context.world.sportEventRepo(),
      squares: context.squares.repo(),
      championship: { recordContestFinishes: async () => 0 },
    }), viaJobHandler);

    await expect(settleGame(settlement, context.gameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(2);

    expect(reads).toEqual([context.gameId, context.gameId, context.gameId]);
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(expectDefined(context.world.contests.get(second.id)).status).toBe(ContestStatus.COMPLETED);
  });

  it('shares a place between entries that won the same number of quarters', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 7);
    context.squares.addBox(context.contest.id, context.bob.id, 0, 0);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 20, awayScore: 0, periodScores: [period(1, 7, 0), period(2, 10, 0), period(3, 17, 0)] });
    await settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) });
    const positions = [...context.world.standings.values()].map((standing) => standing.displayPosition);
    expect(positions).toEqual(['T1', 'T1']);
  });

  it('completes a contest whose numbers were never drawn with no winners and no standings', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 10, awayScore: 0 });
    await settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) });
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(context.squares.winners.has(context.contest.id)).toBe(false);
    expect(context.world.standings.size).toBe(0);
  });

  it('completes a contest on a cancelled game with no winners and no standings', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.squares.addBox(context.contest.id, context.alice.id, 0, 0);
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.CANCELLED });
    await settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) });
    expect(context.contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(context.world.standings.size).toBe(0);
  });

  it('settles nothing on a game whose result was cleared before its job ran, so the contest stays open for the next result', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    context.drawInOrder();
    context.updateGame({ status: MatchStatus.SCHEDULED, homeScore: null, awayScore: null });

    await expect(settleGame(context.settlement, context.gameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(0);

    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(context.world.standings.size).toBe(0);
  });

  it('leaves squares contests on other games of the event unsettled', async () => {
    const context = setup({ status: ContestStatus.ACTIVE });
    const other = context.games.addGame(context.superBowl.id, 2, KICKOFF);
    context.updateGame({ status: MatchStatus.COMPLETED, homeScore: 10, awayScore: 0 });
    await expect(settleGame(context.settlement, squaresGameOf(other.id).sportEventRoundMatchGameId, { completedAt: later(KICKOFF, 4) })).resolves.toBe(0);
    expect(context.contestStatus()).toBe(ContestStatus.ACTIVE);
  });
});

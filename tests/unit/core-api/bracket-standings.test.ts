/**
 * A bracket contest's standings (#721), read once for the live bracket leaderboard and for
 * settlement: each submitted entry's standing picks scored against the results, ranked by points
 * and then by how close its tiebreaker came to the final's total. Against the stateful in-memory
 * world, so the tests assert the frozen standings and the leaderboard rows, not the calls.
 *
 * The bracket is eight teams over three rounds worth 1, 2 and 4. Alice and Bob both pick every
 * game to the better seed, T1 winning it all; Alice guesses the final's total at 140, Bob at 120.
 * Cara has T8 upsetting T1 and T4 going on to lose the final to T2. Dan never submits.
 */
import { settleCorrected } from '../../support/settle-corrected';
import { gameReadersOver } from '../../support/in-memory-match-reads';
import { calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { expect } from '@jest/globals';
import {
  CodedError, CompetitionFieldSource,
  ContestEntryStatus,
  ContestStatus,
  PickOutcome,
  PlayInLinkTargetKind,
  PlayInOutcome,
  ContestType,
  LeaderboardKind,
  SeriesFormat,
  SportEventStatus,
  contestEntrySlotTiebreaker,
  type ContestEntry,
  type ContestScoring,
  type SportEventRoundMatchResults,
  TiebreakerKind,
} from '@poolmaster/shared/domain';
import type { ContestEntryStandingSummaryDto } from '@poolmaster/shared/dto';
import { loadBracketStandings } from '../../../packages/core-api/src/modules/contests/bracket-standings';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import {
  EIGHT_SEEDS,
  eightTeamBracket,
  withResults,
  type GameResult,
} from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { fakeSquaresRepo } from '../../support/repo-fakes';
import { TEST_SCORING, knockoutScoring } from '../../support/scoring-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { AWAY_SIDE, MatchSide } from '../../support/match-sides';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

const T0 = new Date('2027-03-01T00:00:00.000Z');
/** The bracket tips off at noon on 18 March; the test's clock is set either side of it. */
const START = new Date('2027-03-18T12:00:00.000Z');
const BEFORE_START = new Date('2027-03-18T10:00:00.000Z');
const DURING = new Date('2027-03-19T12:00:00.000Z');
const SETTLED_AT = new Date('2027-03-21T23:00:00.000Z');

const { HOME, AWAY } = MatchSide;
const ROUND_ONE_CHALK = new Map<number, GameResult>([[1, { winner: HOME }], [2, { winner: HOME }], [3, { winner: HOME }], [4, { winner: HOME }]]);
const ROUND_TWO_CHALK = new Map<number, GameResult>([
  [5, { home: 'T1', away: 'T4', winner: HOME }],
  [6, { home: 'T2', away: 'T3', winner: HOME }],
]);
const FINAL_T1_70_66 = new Map<number, GameResult>([[7, { home: 'T1', away: 'T2', winner: HOME, homeScore: 70, awayScore: 66 }]]);

const CHALK: Array<[number, string]> = [[1, 'T1'], [2, 'T4'], [3, 'T2'], [4, 'T3'], [5, 'T1'], [6, 'T2'], [7, 'T1']];
const CARA: Array<[number, string]> = [[1, 'T8'], [2, 'T4'], [3, 'T2'], [4, 'T3'], [5, 'T4'], [6, 'T2'], [7, 'T2']];

/** A played single-game final as a best-of-seven with these Games, each given T1's score first. */
function asSeriesFinal(match: SportEventRoundMatchResults, scores: ReadonlyArray<readonly [number, number]>): SportEventRoundMatchResults {
  const [gameOne] = match.games;
  return {
    ...match,
    slot: { ...match.slot, seriesGames: 7, seriesFormat: SeriesFormat.BEST_OF },
    games: scores.map(([home, away], index) => ({
      ...gameOne,
      id: `m7-g${String(index + 1)}`,
      gameNumber: index + 1,
      sideResults: gameOne.sideResults.map((result) => ({ ...result, score: result.sideNumber === AWAY_SIDE ? away : home })),
    })),
  };
}

function setup(options: { scoring?: ContestScoring; contestStatus?: ContestStatus; seeds?: ReadonlyMap<string, number | null>; seats?: EventBracketSeats } = {}) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const sportEvent = world.addSportEvent({ name: 'Regional', startDate: START });
  games.addBracket(eightTeamBracket(sportEvent.id), options.seeds ?? EIGHT_SEEDS);
  const contest = world.addContest(league.id, {
    name: 'Bracket pool',
    status: options.contestStatus ?? ContestStatus.ACTIVE,
    contestType: ContestType.BRACKET,
    sportEventIds: [sportEvent.id],
  });
  world.addConfiguration(contest.id, {
    rules: { contestType: ContestType.BRACKET },
    tiebreaker: { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 },
    scoring: options.scoring ?? knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 }),
  });

  const viewer = world.addUser({ email: 'viewer@example.com' });
  world.addMember(league.id, viewer.id);

  // The bracket's one entry slot (#2016): each entry's status and tiebreaker sit on it.
  const entrySlotId = expectDefined(entrySlotOfEventInFixture(contest, sportEvent.id) ?? undefined);
  const enter = (name: string, entryNumber: number, picks: Array<[number, string]>, tiebreakerValue: number | null, submitted = true) => {
    const squad = world.addSquad(league.id, name);
    const entry: ContestEntry = {
      id: `entry-${name.toLowerCase()}`, contestId: contest.id, squadId: squad.id, entryNumber, name,
      slots: [{
        contestSeasonSlotId: entrySlotId,
        status: submitted ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT,
        ...(tiebreakerValue !== null && { tiebreakerValue }),
      }],
      createdAt: T0, updatedAt: T0,
    };
    world.entries.set(entry.id, entry);
    for (const [matchNumber, team] of picks) {
      games.predictions.set(`${entry.id}:m${matchNumber}`, {
        id: `prediction-${entry.id}-m${matchNumber}`, contestEntryId: entry.id, sportEventRoundMatchId: `m${matchNumber}`,
        sportEventParticipantId: team, fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
      });
    }
    return entry;
  };
  enter('Alice', 1, CHALK, 140);
  enter('Bob', 1, CHALK, 120);
  enter('Cara', 1, CARA, 150);
  enter('Dan', 1, CHALK, 136, false);

  let now = DURING;
  const deps = world.contestServiceDeps({
    eventField: games.fieldService(),
    fieldRows: games.fieldRepo(),
    participants: games.participantRepo(),
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    ...games.gameReaders(),
    now: () => now,
    ...(options.seats !== undefined && { seats: { findForEvent: async () => options.seats ?? null } }),
  });
  const contestService = calledVia(new ContestService(deps), viaMemberRequest);
  const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...games.gameReaders(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

  return {
    entrySlotId, enter,
    world, games, contest, sportEvent, viewer, deps, contestService, settlement,
    setNow: (when: Date) => { now = when; },
    play: (...rounds: Array<ReadonlyMap<number, GameResult>>) => {
      for (const results of rounds) games.putMatches(withResults([...games.matches.values()], results));
    },
    /** The bracket played by its chalk to a best-of-seven final, each of its Games by its score, T1's first. */
    playSeriesFinal: (scores: ReadonlyArray<readonly [number, number]>) => {
      for (const results of [ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66]) games.putMatches(withResults([...games.matches.values()], results));
      games.putMatches([...games.matches.values()].map((match) => (match.id === 'm7' ? asSeriesFinal(match, scores) : match)));
    },
    /** The event and its covered slots complete, as the slot refresh moves them (18.A). */
    completeEvent: () => world.setEventStatus(sportEvent.id, SportEventStatus.COMPLETED),
    settle: () => settlement.settleContest(contest.id, { settleAt: SETTLED_AT }),
  };
}

const rows = (standings: Awaited<ReturnType<typeof loadBracketStandings>>) =>
  standings.entries.map((standing) => [standing.entry.name, standing.score.points, standing.score.maxPossiblePoints, standing.displayPosition]);

/** The contest's standings, over its submitted entries read as a settle reads them. */
const standingsOf = ({ deps, contest, sportEvent, world }: ReturnType<typeof setup>) => loadBracketStandings(deps, contest, sportEvent, (contestId, slotId) => world.entryRepo().findSubmittedOfSlot(contestId, slotId));

/** What a bracket's row says beside its total. */
function bracketOf({ standing }: ContestEntryStandingSummaryDto) {
  if (standing.kind !== LeaderboardKind.BRACKET) throw new Error('expected a bracket row');
  return standing;
}

describe('loadBracketStandings', () => {
  it('scores only the entries that submitted, sharing a place between level entries while the final is unplayed', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);

    const standings = await standingsOf(context);

    // Alice and Bob: 4 correct firsts, 2 + 2 + 4 still possible. Cara: T8 busted, T4, T2 and T2 still in.
    expect(rows(standings)).toEqual([
      ['Alice', 4, 12, 'T1'],
      ['Bob', 4, 12, 'T1'],
      ['Cara', 3, 11, '3'],
    ]);
    expect(standings).toMatchObject({ tiebreakerActual: null, gameCount: 7 });
  });

  it('lists entries sharing a place by entry number, then name, whatever order they were entered in', async () => {
    const context = setup();
    context.world.entries.delete('entry-cara');
    for (const [id, entryNumber, name] of [['entry-zed-1', 1, 'Zed'], ['entry-abe-2', 2, 'Abe'], ['entry-abe-1', 1, 'Abe']] as const) {
      context.world.entries.set(id, {
        id, contestId: context.contest.id, squadId: `squad-${id}`, entryNumber, name,
        slots: [{ contestSeasonSlotId: context.entrySlotId, status: ContestEntryStatus.SUBMITTED }], createdAt: T0, updatedAt: T0,
      });
    }

    const standings = await standingsOf(context);

    expect(standings.entries.map((standing) => [standing.entry.name, standing.entry.entryNumber, standing.displayPosition])).toEqual([
      ['Abe', 1, 'T1'], ['Alice', 1, 'T1'], ['Bob', 1, 'T1'], ['Zed', 1, 'T1'], ['Abe', 2, 'T1'],
    ]);
  });

  it('lists no entry for an event the contest does not cover, since no entry has a row to submit it on', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);

    const standings = await standingsOf({ ...context, contest: { ...context.contest, coveredSlots: [] } });

    expect(standings.entries).toEqual([]);
  });

  it('scores an entry that submitted with no picks 0 with nothing possible, and reads a configuration without bracket rules as starting at round 1', async () => {
    const context = setup();
    const empty: ContestEntry = {
      id: 'entry-empty', contestId: context.contest.id, squadId: 'squad-empty', entryNumber: 1, name: 'Empty',
      slots: [{ contestSeasonSlotId: context.entrySlotId, status: ContestEntryStatus.SUBMITTED }], createdAt: T0, updatedAt: T0,
    };
    context.world.entries.set(empty.id, empty);
    for (const [id, configuration] of context.world.configurations) {
      context.world.configurations.set(id, { ...configuration, rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 } });
    }
    context.play(ROUND_ONE_CHALK);

    const standings = await standingsOf(context);

    expect(standings.gameCount).toBe(7);
    expect(rows(standings).at(-1)).toEqual(['Empty', 0, 0, '4']);
  });

  it('shrinks each entry\'s most possible as its picks bust, round by round', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const standings = await standingsOf(context);

    // Cara's T4 lost game 5, so her final pick of T2 (worth 4) is all she has left to play for.
    expect(rows(standings)).toEqual([
      ['Alice', 8, 12, 'T1'],
      ['Bob', 8, 12, 'T1'],
      ['Cara', 5, 9, '3'],
    ]);
  });

  it('names each entry\'s pick to win the final with its field row and seed, pending while its team is still playing and busted once it is out', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    const champions = async () => (await standingsOf(context)).entries
      .map((standing) => [standing.entry.name, standing.champion]);
    const t1 = { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1 };
    const t2 = { sportEventParticipantId: 'T2', name: 'Team T2', seedNumber: 2 };

    expect(await champions()).toEqual([
      ['Alice', { ...t1, outcome: PickOutcome.PENDING }],
      ['Bob', { ...t1, outcome: PickOutcome.PENDING }],
      ['Cara', { ...t2, outcome: PickOutcome.PENDING }],
    ]);

    context.play(FINAL_T1_70_66);
    expect(await champions()).toEqual([
      ['Alice', { ...t1, outcome: PickOutcome.CORRECT }],
      ['Bob', { ...t1, outcome: PickOutcome.CORRECT }],
      ['Cara', { ...t2, outcome: PickOutcome.BUSTED }],
    ]);
  });

  it('gives a champion pick from an unseeded field row a null seed, rather than leaving it out', async () => {
    const context = setup({ seeds: new Map([...EIGHT_SEEDS, ['T2', null]]) });
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const standings = await standingsOf(context);

    expect(standings.entries.find((standing) => standing.entry.name === 'Cara')?.champion)
      .toEqual({ sportEventParticipantId: 'T2', name: 'Team T2', seedNumber: null, outcome: PickOutcome.PENDING });
  });

  it('breaks the tie on points with the tiebreaker closest to the final\'s total once it is played', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);

    const standings = await standingsOf(context);

    // The final totals 136: Alice's 140 is 4 away, Bob's 120 is 16 away.
    expect(rows(standings)).toEqual([
      ['Alice', 12, 12, '1'],
      ['Bob', 12, 12, '2'],
      ['Cara', 5, 5, '3'],
    ]);
    expect(standings.tiebreakerActual).toBe(136);
    expect(standings.entries[0].score).toMatchObject({ correctPickCount: 7, decidedPickCount: 7 });
  });

  it('breaks the tie by the combined score of the last game when the final is a best-of series, never by its games won', async () => {
    const context = setup();
    context.enter('Ann', 1, CHALK, 212);
    context.enter('Ben', 1, CHALK, 9);
    context.playSeriesFinal([[101, 90], [95, 99], [120, 111], [88, 97], [104, 92], [108, 104]]);

    const standings = await standingsOf(context);

    // T1 wins 4 games to 2, the last of them 108 to 104: 212. Against the 6 games won, Ben's 9 would rank first.
    expect(standings.tiebreakerActual).toBe(212);
    expect(rows(standings).map(([name, , , place]) => [name, place])).toEqual([
      ['Ann', '1'], ['Alice', '2'], ['Bob', '3'], ['Ben', '4'], ['Cara', '5'],
    ]);
  });

  it('leaves entries level on points sharing their place while the played final has no result to read', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    const gameResults = { ...context.deps.gameResults, matchResults: async () => null };

    const standings = await standingsOf({ ...context, deps: { ...context.deps, gameResults } });

    expect(standings.tiebreakerActual).toBeNull();
    expect(rows(standings).map(([name, , , place]) => [name, place])).toEqual([['Alice', 'T1'], ['Bob', 'T1'], ['Cara', '3']]);
  });
});

describe('ContestSettlementService — a bracket contest (#721)', () => {
  it('freezes each submitted entry\'s points and place as its event and contest standing, and completes the contest', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();

    const summary = await context.settle();
    const eventSlot = context.entrySlotId;

    const frozen = [...context.world.standings.values()]
      .map((row) => [row.contestEntryId, row.totalScore, row.position, row.displayPosition, row.scoredPickCount])
      .sort((left, right) => Number(left[2]) - Number(right[2]));
    expect(frozen).toEqual([
      ['entry-alice', 12, 1, '1', 7],
      ['entry-bob', 12, 2, '2', 7],
      ['entry-cara', 5, 3, '3', 7],
    ]);
    expect([...context.world.slotStandings.values()]
      .sort((left, right) => left.contestEntryId.localeCompare(right.contestEntryId))
      .map((row) => [row.contestEntryId, row.contestSeasonSlotId, row.totalScore]))
      .toEqual([['entry-alice', eventSlot, 12], ['entry-bob', eventSlot, 12], ['entry-cara', eventSlot, 5]]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
    expect(summary).toEqual({ contestId: context.contest.id, slotsSettled: 1, standingsUpserted: 3, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  });

  it('leaves the contest ACTIVE when its championship write fails, and a retry completes it without freezing its slot again', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    let failNext = true;
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(), ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(), contests: context.world.contestRepo(), sportEvents: context.world.sportEventRepo(), squares: fakeSquaresRepo(),
      championship: {
        recordContestFinishes: async () => {
          if (!failNext) return 0;
          failNext = false;
          throw new Error('championship write failed');
        },
      },
    }), viaJobHandler);
    const settle = () => settlement.settleContest(context.contest.id, { settleAt: SETTLED_AT });

    await expect(settle()).rejects.toThrow('championship write failed');
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);

    await expect(settle()).resolves.toEqual({ contestId: context.contest.id, slotsSettled: 0, standingsUpserted: 3, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  });

  it('freezes the same points and places the live bracket leaderboard showed with every result in, before the event completed', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    const live = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    context.completeEvent();

    await context.settle();

    const frozen = [...context.world.standings.values()]
      .sort((left, right) => (left.position ?? Infinity) - (right.position ?? Infinity))
      .map((row) => [row.contestEntryId, row.totalScore, row.displayPosition]);
    expect(frozen).toEqual(live.board.entries.map((row) => [row.id, Number(row.totalText), row.displayPosition]));
  });

  it('reads the bracket\'s matchups and field once for each bracket contest it settles, and the final\'s score only for the one with a tiebreaker', async () => {
    const context = setup();
    const second = context.world.addContest(context.world.addLeague().id, {
      name: 'Second bracket pool',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.BRACKET,
      sportEventIds: [context.sportEvent.id],
    });
    context.world.addConfiguration(second.id, {
      rules: { contestType: ContestType.BRACKET },
      scoring: knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 }),
    });
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    const reads: string[] = [];
    const matches = context.games.matchRepo();
    const field = context.games.fieldService();
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(),
      ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(),
      ...gameReadersOver({
        ...matches,
        findShapesBySportEvents: async (sportEventIds) => {
          reads.push(`shapes:${sportEventIds.join(',')}`);
          return matches.findShapesBySportEvents(sportEventIds);
        },
        findMatchResults: async (matchId) => {
          reads.push(`results:${matchId}`);
          return matches.findMatchResults(matchId);
        },
      }),
      eventField: {
        scoringPlayers: async () => [],
        scoringField: async (sportEventId) => {
          reads.push(`field:${sportEventId}`);
          return field.scoringField(sportEventId);
        },
        bracketTeams: async (sportEventId) => {
          reads.push(`teams:${sportEventId}`);
          return field.bracketTeams(sportEventId);
        },
      },
      contests: context.world.contestRepo(),
      sportEvents: context.world.sportEventRepo(),
      squares: fakeSquaresRepo(),
      championship: { recordContestFinishes: async () => 0 },
    }), viaJobHandler);

    const summaries = [await settlement.settleContest(context.contest.id, { settleAt: SETTLED_AT }), await settlement.settleContest(second.id, { settleAt: SETTLED_AT })];

    expect(summaries.map((summary) => summary.completed)).toEqual([true, true]);
    const finalId = expectDefined([...context.games.matches.values()].reduce((last, match) => (match.roundNumber > last.roundNumber ? match : last))).id;
    expect(reads.sort()).toEqual([`results:${finalId}`, `shapes:${context.sportEvent.id}`, `shapes:${context.sportEvent.id}`, `teams:${context.sportEvent.id}`, `teams:${context.sportEvent.id}`]);
  });

  it('settles nothing for a bracket whose covered slots have not finished', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);

    const summary = await context.settle();

    expect(summary).toMatchObject({ slotsSettled: 0, completed: false });
    expect(context.world.standings.size).toBe(0);
  });

  it('fails the settlement for good of a bracket whose scoring is not knockout round points, writing nothing and leaving it ACTIVE', async () => {
    const context = setup({ scoring: TEST_SCORING });
    context.completeEvent();

    await expect(context.settle()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect([context.world.standings.size, context.world.slotStandings.size]).toEqual([0, 0]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);
  });

  it('completes a bracket whose covered slots were cancelled with no standings, whatever results it holds', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.world.setEventStatus(context.sportEvent.id, SportEventStatus.CANCELLED);

    const summary = await context.settle();

    expect([context.world.standings.size, context.world.slotStandings.size]).toEqual([0, 0]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
    expect(summary).toMatchObject({ completed: true, standingsUpserted: 0 });
  });
});

describe('ContestSettlementService — what a bracket saves (#3969)', () => {
  /** The entry's saved results and points by game; the saved team is checked on its own. */
  const savedPicks = (context: ReturnType<typeof setup>, entryId: string) =>
    [1, 2, 3, 4, 5, 6, 7].map((matchNumber) => {
      const settled = expectDefined(context.games.predictions.get(`${entryId}:m${matchNumber}`)).settled;
      return settled === null ? null : { result: settled.result, points: settled.points };
    });
  const slotRow = (context: ReturnType<typeof setup>, entryId: string) =>
    expectDefined([...context.world.slotStandings.values()].find((row) => row.contestEntryId === entryId));

  it('saves each pick\'s result and round points, each entry\'s correct pick count, and the final\'s total the tiebreakers ranked against', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    await context.settle();

    const { CORRECT, BUSTED } = PickOutcome;
    expect(savedPicks(context, 'entry-cara')).toEqual([
      { result: BUSTED, points: 0 }, { result: CORRECT, points: 1 }, { result: CORRECT, points: 1 }, { result: CORRECT, points: 1 },
      { result: BUSTED, points: 0 }, { result: CORRECT, points: 2 }, { result: BUSTED, points: 0 },
    ]);
    expect(savedPicks(context, 'entry-cara').reduce((sum, pick) => sum + (pick?.points ?? 0), 0)).toBe(slotRow(context, 'entry-cara').totalScore);
    expect(slotRow(context, 'entry-cara')).toMatchObject({ totalScore: 5, correctPickCount: 4 });
    expect(context.world.survivorWeeks.size).toBe(0);
    expect(expectDefined(context.world.standings.get('entry-alice'))).toMatchObject({ totalScore: 12, correctPickCount: 7 });
    // The bracket counted its seven games, and each entry's champion pick is its pick on the final.
    expect(context.world.settledSlots.get(context.entrySlotId)).toEqual({ tiebreakerActual: 136, countedGameCount: 7 });
    expect(context.world.bracketSeasons.get('entry-cara')).toEqual({ championPredictionId: expectDefined(context.games.predictions.get('entry-cara:m7')).id });
    const caraPicks = [...context.games.predictions.values()].filter((pick) => pick.contestEntryId === 'entry-cara');
    expect(caraPicks.every((pick) => pick.settled?.sportEventParticipantId === pick.sportEventParticipantId)).toBe(true);
  });

  it('saves a play-in seat pick that wins as the team that filled the seat, with its result and points, and as the entry\'s champion pick when it is the pick on the final', async () => {
    // A play-in's winner fills game 1's away seat, the 8 seed's: T8 comes through it.
    const SEAT = 'seat-8';
    const roundOne = expectDefined(eightTeamBracket('event-for-slot').find((match) => match.matchNumber === 1)).slot.seasonSlotId;
    const seat = (seatId: string, slotId: string, matchNumber: number, startingSideNumber: number, participantId: string | null) => ({
      seatId, slotId, seedGroupId: null, seed: slotId === 'PI' ? null : 8, matchNumber, startingSideNumber, participantId, teamSetAt: null,
    });
    const seats: EventBracketSeats = {
      rounds: [], seedGroups: [], fieldSource: CompetitionFieldSource.SEATS,
      seats: [seat('pi-1', 'PI', 1, 1, 'T8'), seat('pi-2', 'PI', 1, 2, 'T9'), seat(SEAT, roundOne, 1, AWAY_SIDE, null)],
      playInLinks: [{ slotId: 'PI', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: SEAT } }],
    };
    const context = setup({ seats });
    // Erin picks the seat to win games 1, 5 and the final, and the better seed elsewhere.
    const erin = 'entry-cara';
    for (const matchNumber of [1, 5, 7]) {
      const prediction = expectDefined(context.games.predictions.get(`${erin}:m${String(matchNumber)}`));
      context.games.predictions.set(`${erin}:m${String(matchNumber)}`, { ...prediction, sportEventParticipantId: null, fedSeasonSeatId: SEAT });
    }
    context.play(
      new Map<number, GameResult>([[1, { winner: AWAY }], [2, { winner: HOME }], [3, { winner: HOME }], [4, { winner: HOME }]]),
      new Map<number, GameResult>([[5, { home: 'T8', away: 'T4', winner: HOME }], [6, { home: 'T2', away: 'T3', winner: HOME }]]),
      new Map<number, GameResult>([[7, { home: 'T8', away: 'T2', winner: HOME, homeScore: 70, awayScore: 66 }]]),
    );
    context.completeEvent();
    await context.settle();

    const saved = (matchNumber: number) => expectDefined(context.games.predictions.get(`${erin}:m${String(matchNumber)}`)).settled;
    // T8, through the seat, wins each: right each time, with the round's points, saved as T8.
    expect([1, 5, 7].map(saved)).toEqual([
      { result: PickOutcome.CORRECT, points: 1, sportEventParticipantId: 'T8' },
      { result: PickOutcome.CORRECT, points: 2, sportEventParticipantId: 'T8' },
      { result: PickOutcome.CORRECT, points: 4, sportEventParticipantId: 'T8' },
    ]);
    expect(context.world.bracketSeasons.get(erin)).toEqual({ championPredictionId: `prediction-${erin}-m7` });
  });

  it('keeps the saved facts when the final\'s result is corrected with no Re-settle, and rewrites picks, counts, totals and the tiebreaker value together on the Re-settle', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    await context.settle();
    context.play(new Map<number, GameResult>([[7, { home: 'T1', away: 'T2', winner: AWAY, homeScore: 66, awayScore: 71 }]]));
    await context.settle();

    expect(savedPicks(context, 'entry-alice')[6]).toEqual({ result: PickOutcome.CORRECT, points: 4 });
    expect(context.world.settledSlots.get(context.entrySlotId)?.tiebreakerActual).toBe(136);

    const seasonSlotId = expectDefined(context.contest.coveredSlots[0]).seasonSlotId;
    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId, settleAt: SETTLED_AT });

    expect(savedPicks(context, 'entry-alice')[6]).toEqual({ result: PickOutcome.BUSTED, points: 0 });
    expect(savedPicks(context, 'entry-cara')[6]).toEqual({ result: PickOutcome.CORRECT, points: 4 });
    expect(slotRow(context, 'entry-cara')).toMatchObject({ totalScore: 9, correctPickCount: 5 });
    expect(expectDefined(context.world.standings.get('entry-cara'))).toMatchObject({ totalScore: 9, correctPickCount: 5 });
    expect(context.world.settledSlots.get(context.entrySlotId)?.tiebreakerActual).toBe(137);
  });
});

describe('ContestService.getBracketLeaderboard', () => {
  async function refusal(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(() => undefined, (caught: unknown) => caught);
  }

  it('refuses the leaderboard before the event starts, while picks are hidden, with CONTEST_LEADERBOARD_PICKS_HIDDEN', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);

    const error = await refusal(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id));

    expect(error).toBeInstanceOf(CodedError);
    expect(error).toMatchObject({ code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
  });

  it('refuses a contest that is not a bracket with CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, contestType: ContestType.PICK_EM });

    const error = await refusal(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id));

    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });

  it('fails as a fault (a 500) for a bracket with no configuration to score by, and refuses one not scored by knockout round points with CONTEST_LEADERBOARD_SCORING_MISMATCH', async () => {
    const missing = setup();
    missing.world.configurations.clear();
    await expect(missing.contestService.getBracketLeaderboard(missing.contest.id, missing.viewer.id))
      .rejects.toThrow(/has no configuration/);

    const golf = setup({ scoring: TEST_SCORING });
    expect(await refusal(golf.contestService.getBracketLeaderboard(golf.contest.id, golf.viewer.id)))
      .toMatchObject({ code: 'CONTEST_LEADERBOARD_SCORING_MISMATCH' });
  });

  it('fails the leaderboard with the read\'s own error when the bracket\'s games cannot be read, never as a scoring refusal', async () => {
    const context = setup();
    const lost = new Error('the bracket\'s games could not be read');
    context.deps.eventGames.eventShapes = () => Promise.reject(lost);

    expect(await refusal(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id))).toBe(lost);
  });

  it('answers the live standings once the event is under way: points, most possible and each entry\'s champion pick, in place order', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard).toMatchObject({ contestId: context.contest.id, events: [expect.objectContaining({ sportEventId: context.sportEvent.id })], eventCancelled: false, finalTotalPoints: null, tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME });
    expect(leaderboard.entries.map((row) => [row.name, row.displayPosition, row.totalText, bracketOf(row).maxPossiblePoints])).toEqual([
      ['Alice', 'T1', '8', 12],
      ['Bob', 'T1', '8', 12],
      ['Cara', '3', '5', 9],
    ]);
    expect(leaderboard.entries.map((row) => [row.name, bracketOf(row).champion])).toEqual([
      ['Alice', { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1, outcome: PickOutcome.PENDING }],
      ['Bob', { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1, outcome: PickOutcome.PENDING }],
      ['Cara', { sportEventParticipantId: 'T2', name: 'Team T2', seedNumber: 2, outcome: PickOutcome.PENDING }],
    ]);
  });

  it('names the viewer\'s own entry placed highest, and none to a viewer whose team has no entry or who has no team (#4270)', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    const squadOf = (entryId: string) => expectDefined(context.world.entries.get(entryId)).squadId;
    const memberOf = (squadId: string) => {
      const user = context.world.addUser({ email: `${squadId}@example.com` });
      context.world.addMember(context.contest.leagueId, user.id);
      context.world.addSquadMember(squadId, user.id);
      return user.id;
    };
    // Cara's team holds Bob's entry too, so its best is Bob's, placed above Cara's.
    const bob = expectDefined(context.world.entries.get('entry-bob'));
    context.world.entries.set(bob.id, { ...bob, squadId: squadOf('entry-cara') });
    const [cara, alice, onlooker] = [memberOf(squadOf('entry-cara')), memberOf(squadOf('entry-alice')), memberOf(context.world.addSquad(context.contest.leagueId, 'Onlookers').id)];

    const answers = await Promise.all([cara, alice, onlooker, context.viewer.id].map((userId) => context.contestService.getBracketLeaderboard(context.contest.id, userId)));

    expect(answers.map(({ board }) => board.myBestEntryId)).toEqual(['entry-bob', 'entry-alice', null, null]);
    const mine = await context.contestService.getBracketLeaderboard(context.contest.id, cara, { mine: true });
    expect([mine.board.entries.map(({ id }) => id), mine.board.entryCount, mine.board.myBestEntryId]).toEqual([['entry-bob', 'entry-cara'], 3, 'entry-bob']);
  });

  it('says it stands level until a pick comes true, and is read again 30 seconds after each answer while live and never once final', async () => {
    const context = setup();
    const read = () => context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    const inHalfAMinute = { answeredAt: DURING, checkAgainAt: new Date(DURING.getTime() + 30_000) };

    const before = await read();
    expect([before.board.standsLevel, before.times]).toEqual([true, inHalfAMinute]);

    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    const live = await read();
    expect([live.board.standsLevel, live.times]).toEqual([false, inHalfAMinute]);

    context.completeEvent();
    await context.settle();
    const final = await read();
    expect([final.board.contestStatus, final.board.standsLevel, final.times]).toEqual([ContestStatus.COMPLETED, false, { answeredAt: expect.any(Date), checkAgainAt: null }]);
  });

  it('answers a COMPLETED contest from the standings frozen at settlement, so a later result correction changes no place or points', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    await context.settle();
    const settled = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;
    // A correction after settlement: the final was really won by T2, 66 to 70.
    context.play(new Map([[7, { home: 'T1', away: 'T2', winner: AWAY, homeScore: 66, awayScore: 70 }]]));

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard.entries.map((row) => [row.name, row.displayPosition, row.totalText, bracketOf(row).maxPossiblePoints])).toEqual([
      ['Alice', '1', '12', 12],
      ['Bob', '2', '12', 12],
      ['Cara', '3', '5', 5],
    ]);
    // Neither do the champions nor the final's total: each was saved with the bracket.
    expect(leaderboard).toEqual(settled);
    expect(leaderboard).toMatchObject({ finalTotalPoints: 136 });
    expect(leaderboard.entries.map((row) => bracketOf(row).champion?.outcome)).toEqual([PickOutcome.CORRECT, PickOutcome.CORRECT, PickOutcome.BUSTED]);
  });

  it('shows no champion for an entry that settled with no pick on the final, and none\'s seed when its team has none', async () => {
    const context = setup({ seeds: new Map([...EIGHT_SEEDS, ['T1', null]]) });
    context.enter('Eve', 1, CHALK.slice(0, 6), 130);
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    const live = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;
    context.completeEvent();
    await context.settle();

    const settled = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    const championsOf = (board: typeof live) => Object.fromEntries(board.entries.map((row) => [row.name, bracketOf(row).champion]));
    const noSeed = { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: null, outcome: PickOutcome.CORRECT };
    expect(championsOf(settled)).toEqual({ Alice: noSeed, Bob: noSeed, Cara: expect.objectContaining({ sportEventParticipantId: 'T2' }), Eve: null });
    expect(championsOf(live)).toEqual(championsOf(settled));
  });

  it('fails the board of a COMPLETED bracket whose settle saved no games counted, or a standing with no place, rather than working either out again', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    await context.settle();
    const board = () => refusal(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id));

    const [first] = await context.world.standingRepo().findByContest(context.contest.id);
    await context.world.standingRepo().upsertMany(context.contest.id, [{ ...first, position: null, displayPosition: null, survivor: null, bracket: null }]);
    expect(await board()).toEqual(new Error(`Settled bracket contest ${context.contest.id} holds an incomplete standing for entry ${first.contestEntryId}.`));

    context.world.settledSlots.clear();
    expect(await board()).toEqual(new Error(`Settled bracket contest ${context.contest.id} saved no count of its games.`));

    context.world.standings.clear();
    expect(await board()).toEqual(new Error(`Completed contest ${context.contest.id} saved no standing for entry entry-alice.`));
  });

  it('shows every entry unscored on a bracket whose event was just cancelled, before the contest has settled', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.world.setEventStatus(context.sportEvent.id, SportEventStatus.CANCELLED);

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);
    expect(leaderboard).toMatchObject({ eventCancelled: true, finalTotalPoints: null });
    expect(leaderboard.entries.map((row) => [row.name, row.displayPosition, row.totalText, bracketOf(row).champion])).toEqual([['Alice', 'T1', '0', null], ['Bob', 'T1', '0', null], ['Cara', 'T1', '0', null]]);
  });

  it('answers a bracket whose event was cancelled with every entry unscored and level, reading none of its games, since a cancelled event counts for nothing', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.world.setEventStatus(context.sportEvent.id, SportEventStatus.CANCELLED);
    await context.settle();

    const shapeReads = jest.spyOn(context.deps.eventGames, 'eventShapes');
    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard).toMatchObject({ eventCancelled: true, finalTotalPoints: null });
    expect(leaderboard.entries.map((row) => [row.name, row.totalText, bracketOf(row).maxPossiblePoints])).toEqual([
      ['Alice', '0', 0],
      ['Bob', '0', 0],
      ['Cara', '0', 0],
    ]);
    expect(leaderboard.entries.map((row) => row.displayPosition)).toEqual(['T1', 'T1', 'T1']);
    expect(shapeReads).not.toHaveBeenCalled();
  });
});

describe('ContestService — roster reads and writes a prediction contest refuses', () => {
  it('refuses the roster leaderboard of a bracket contest with CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup();

    const error = await context.contestService.getLeaderboard(context.contest.id, context.viewer.id).then(() => undefined, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(CodedError);
    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });

  it('refuses the roster leaderboard of a pick\'em contest with CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, contestType: ContestType.PICK_EM });

    const error = await context.contestService.getLeaderboard(context.contest.id, context.viewer.id).then(() => undefined, (caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });

  it('refuses setting a bracket entry\'s tiebreaker through the entry update with CONTEST_FORMAT_MISMATCH, leaving it unchanged', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);
    const owner = context.world.addUser({ email: 'owner@example.com' });
    context.world.addMember(context.contest.leagueId, owner.id);
    const alice = expectDefined(context.world.entries.get('entry-alice'));
    context.world.addSquadMember(alice.squadId, owner.id);

    const error = await context.contestService.updateEntry(context.contest.id, alice.id, owner.id, { tiebreakerValue: 99 })
      .then(() => undefined, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(CodedError);
    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
    expect(contestEntrySlotTiebreaker(expectDefined(context.world.entries.get('entry-alice')), context.entrySlotId)).toBe(140);
  });
});

describe('ContestService.livePositionsOfMany, for one contest', () => {
  const squadOf = (context: ReturnType<typeof setup>, entryId: string) => expectDefined(context.world.entries.get(entryId)).squadId;

  it('places each ranked entry by its squad as the live leaderboard ranks it, ties sharing, and leaves out an entry not submitted', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const positions = (await context.contestService.livePositionsOfMany([context.contest])).get(context.contest.id);

    expect(positions).toEqual([
      { squadId: squadOf(context, 'entry-alice'), position: 1 },
      { squadId: squadOf(context, 'entry-bob'), position: 1 },
      { squadId: squadOf(context, 'entry-cara'), position: 3 },
    ]);
  });

  it('ranks nobody while picks are hidden, rather than refusing, since a contest not under way has no places yet', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);

    expect((await context.contestService.livePositionsOfMany([context.contest])).get(context.contest.id)).toEqual([]);
  });

  it('ranks nobody in a squares contest, whose grid has no places until it settles', async () => {
    const context = setup();
    const squares = { ...context.contest, contestType: ContestType.SQUARES };
    context.world.contests.set(squares.id, squares);

    expect((await context.contestService.livePositionsOfMany([squares])).get(context.contest.id)).toEqual([]);
  });
});

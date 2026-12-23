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
import { calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { expect } from '@jest/globals';
import {
  ContestEntryStatus,
  ContestStatus,
  PickOutcome,
  ContestType,
  SportEventStatus,
  contestEntrySlotTiebreaker,
  type ContestEntry,
  type ContestScoring,
  TiebreakerKind,
} from '@poolmaster/shared/domain';
import { loadBracketStandings } from '../../../packages/core-api/src/modules/contests/bracket-standings';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import {
  ContestEntryOperationError,
  ContestOperationError,
  ContestService,
} from '../../../packages/core-api/src/modules/contests/service';
import { LEADERBOARD_BOARD_FORMAT, LeaderboardKind } from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';
import {
  EIGHT_SEEDS,
  eightTeamBracket,
  withResults,
  type GameResult,
} from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
import { placeOnStoredBoard, storeUnderOlderBoardFormat, type InMemoryLeaderboardSnapshots } from '../../support/in-memory-leaderboard-snapshots';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { fakeSquaresRepo } from '../../support/repo-fakes';
import { TEST_SCORING, knockoutScoring } from '../../support/scoring-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { fakeLogger } from '../../support/fake-logger';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { buildPickEmLeaderboard } from '../../factories';
import { MatchSide } from '../../support/match-sides';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';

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

function setup(options: { scoring?: ContestScoring; contestStatus?: ContestStatus; seeds?: ReadonlyMap<string, number | null> } = {}) {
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
        sportEventParticipantId: team, fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, createdAt: T0, updatedAt: T0,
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
    eventParticipants: games.fieldService(),
    predictions: games.predictionRepo(),
    matches: games.matchRepo(),
    now: () => now,
  });
  const contestService = calledVia(new ContestService(deps), viaMemberRequest);
  const settlement = calledVia(new ContestSettlementService({ eventResults: testEventResults(), ...UNCONTENDED_SCOPE_LOCKS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, matches: games.matchRepo(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

  return {
    entrySlotId,
    world, games, contest, sportEvent, viewer, deps, contestService, settlement,
    setNow: (when: Date) => { now = when; },
    play: (...rounds: Array<ReadonlyMap<number, GameResult>>) => {
      for (const results of rounds) games.putMatches(withResults([...games.matches.values()], results));
    },
    /** The event and its covered slots complete, as the slot refresh moves them (18.A). */
    completeEvent: () => world.setEventStatus(sportEvent.id, SportEventStatus.COMPLETED),
    settle: () => settlement.settleContest(contest.id, { settleAt: SETTLED_AT }),
  };
}

const rows = (standings: Awaited<ReturnType<typeof loadBracketStandings>>) =>
  standings.entries.map((standing) => [standing.entry.name, standing.score.points, standing.score.maxPossiblePoints, standing.displayPosition]);

describe('loadBracketStandings', () => {
  it('scores only the entries that submitted, sharing a place between level entries while the final is unplayed', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);

    const standings = await loadBracketStandings(context.deps, context.contest, context.sportEvent);

    // Alice and Bob: 4 correct firsts, 2 + 2 + 4 still possible. Cara: T8 busted, T4, T2 and T2 still in.
    expect(rows(standings)).toEqual([
      ['Alice', 4, 12, 'T1'],
      ['Bob', 4, 12, 'T1'],
      ['Cara', 3, 11, '3'],
    ]);
    expect(standings).toMatchObject({ finalTotalPoints: null, gameCount: 7 });
  });

  it('lists no entry for an event the contest does not cover, since no entry has a row to submit it on', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);

    const standings = await loadBracketStandings(context.deps, { ...context.contest, coveredSlots: [] }, context.sportEvent);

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

    const standings = await loadBracketStandings(context.deps, context.contest, context.sportEvent);

    expect(standings.gameCount).toBe(7);
    expect(rows(standings).at(-1)).toEqual(['Empty', 0, 0, '4']);
  });

  it('shrinks each entry\'s most possible as its picks bust, round by round', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const standings = await loadBracketStandings(context.deps, context.contest, context.sportEvent);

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
    const champions = async () => (await loadBracketStandings(context.deps, context.contest, context.sportEvent)).entries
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

    const standings = await loadBracketStandings(context.deps, context.contest, context.sportEvent);

    expect(standings.entries.find((standing) => standing.entry.name === 'Cara')?.champion)
      .toEqual({ sportEventParticipantId: 'T2', name: 'Team T2', seedNumber: null, outcome: PickOutcome.PENDING });
  });

  it('breaks the tie on points with the tiebreaker closest to the final\'s total once it is played', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);

    const standings = await loadBracketStandings(context.deps, context.contest, context.sportEvent);

    // The final totals 136: Alice's 140 is 4 away, Bob's 120 is 16 away.
    expect(rows(standings)).toEqual([
      ['Alice', 12, 12, '1'],
      ['Bob', 12, 12, '2'],
      ['Cara', 5, 5, '3'],
    ]);
    expect(standings.finalTotalPoints).toBe(136);
    expect(standings.entries[0].score).toMatchObject({ correctPickCount: 7, decidedPickCount: 7 });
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
    expect(summary).toEqual({ contestId: context.contest.id, slotsSettled: 1, standingsUpserted: 3, completed: true, waiting: null });
  });

  it('leaves the contest ACTIVE when its championship write fails, and a retry completes it without freezing its slot again', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    let failNext = true;
    const settlement = calledVia(new ContestSettlementService({ eventResults: testEventResults(), ...UNCONTENDED_SCOPE_LOCKS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(), ...context.deps, matches: context.games.matchRepo(), contests: context.world.contestRepo(), sportEvents: context.world.sportEventRepo(), squares: fakeSquaresRepo(),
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

    await expect(settle()).resolves.toEqual({ contestId: context.contest.id, slotsSettled: 0, standingsUpserted: 3, completed: true, waiting: null });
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
    expect(frozen).toEqual(live.board.entries.map((row) => [row.entryId, row.points, row.displayPosition]));
  });

  it('reads the bracket\'s games and field once for each bracket contest it settles, and settles each of them', async () => {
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
    const settlement = calledVia(new ContestSettlementService({ eventResults: testEventResults(), ...UNCONTENDED_SCOPE_LOCKS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(),
      ...context.deps,
      matches: {
        findBySportEvent: async (sportEventId) => {
          reads.push(`matches:${sportEventId}`);
          return matches.findBySportEvent(sportEventId);
        },
        findBySportEvents: async (sportEventIds) => {
          reads.push(...sportEventIds.map((sportEventId) => `matches:${sportEventId}`));
          return matches.findBySportEvents(sportEventIds);
        },
        findByGameId: async (gameId) => matches.findByGameId(gameId),
      },
      eventParticipants: {
        listEventPlayers: async () => [],
        listEventParticipants: async (sportEventId) => {
          reads.push(`field:${sportEventId}`);
          return field.listEventParticipants(sportEventId);
        },
      },
      contests: context.world.contestRepo(),
      sportEvents: context.world.sportEventRepo(),
      squares: fakeSquaresRepo(),
      championship: { recordContestFinishes: async () => 0 },
    }), viaJobHandler);

    const summaries = [await settlement.settleContest(context.contest.id, { settleAt: SETTLED_AT }), await settlement.settleContest(second.id, { settleAt: SETTLED_AT })];

    expect(summaries.map((summary) => summary.completed)).toEqual([true, true]);
    expect(reads.sort()).toEqual([`field:${context.sportEvent.id}`, `field:${context.sportEvent.id}`, `matches:${context.sportEvent.id}`, `matches:${context.sportEvent.id}`]);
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

describe('ContestService.getBracketLeaderboard', () => {
  async function refusal(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(() => undefined, (caught: unknown) => caught);
  }

  it('refuses the leaderboard before the event starts, while picks are hidden, with CONTEST_LEADERBOARD_PICKS_HIDDEN', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);

    const error = await refusal(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id));

    expect(error).toBeInstanceOf(ContestOperationError);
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

  it('answers the live standings once the event is under way: points, most possible, correct picks, tiebreakers and each entry\'s champion pick', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard).toMatchObject({ contestId: context.contest.id, sportEventId: context.sportEvent.id, eventCancelled: false, gameCount: 7, finalTotalPoints: null });
    expect(leaderboard.entries.map((row) => [row.entryName, row.displayPosition, row.points, row.maxPossiblePoints, row.correctPickCount, row.tiebreakerValue])).toEqual([
      ['Alice', 'T1', 8, 12, 6, 140],
      ['Bob', 'T1', 8, 12, 6, 120],
      ['Cara', '3', 5, 9, 4, 150],
    ]);
    expect(leaderboard.entries.map((row) => [row.entryName, row.champion])).toEqual([
      ['Alice', { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1, outcome: PickOutcome.PENDING }],
      ['Bob', { sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1, outcome: PickOutcome.PENDING }],
      ['Cara', { sportEventParticipantId: 'T2', name: 'Team T2', seedNumber: 2, outcome: PickOutcome.PENDING }],
    ]);
  });

  it('answers a COMPLETED contest from the standings frozen at settlement, so a later result correction changes no place or points', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.completeEvent();
    await context.settle();
    // A correction after settlement: the final was really won by T2, 66 to 70.
    context.play(new Map([[7, { home: 'T1', away: 'T2', winner: AWAY, homeScore: 66, awayScore: 70 }]]));

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard.entries.map((row) => [row.entryName, row.displayPosition, row.points, row.maxPossiblePoints])).toEqual([
      ['Alice', '1', 12, 12],
      ['Bob', '2', 12, 12],
      ['Cara', '3', 5, 5],
    ]);
  });

  it('answers a bracket whose event was cancelled with every entry unscored, since a cancelled event counts for nothing', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK, FINAL_T1_70_66);
    context.world.setEventStatus(context.sportEvent.id, SportEventStatus.CANCELLED);
    await context.settle();

    const leaderboard = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;

    expect(leaderboard).toMatchObject({ eventCancelled: true, gameCount: 0, finalTotalPoints: null });
    expect(leaderboard.entries.map((row) => [row.entryName, row.points, row.maxPossiblePoints, row.correctPickCount])).toEqual([
      ['Alice', 0, 0, 0],
      ['Bob', 0, 0, 0],
      ['Cara', 0, 0, 0],
    ]);
  });
});

describe('Stored bracket leaderboards (#1435)', () => {
  it('rebuilds nothing, and reads no contest, when no board of the changed contests or events is stored', async () => {
    const context = setup();
    const findByIds = jest.spyOn(context.deps.contests, 'findByIds');

    await expect(context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [context.sportEvent.id], contestIds: [] })).resolves.toBe(0);
    expect(findByIds).not.toHaveBeenCalled();
  });

  it('skips a stored board whose contest is gone, counting it as unchanged', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    context.world.contests.delete(context.contest.id);

    await expect(context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [], contestIds: [context.contest.id] })).resolves.toBe(0);
    expect(context.world.leaderboardSnapshots.rows.size).toBe(1);
  });

  it('skips a stored board of a contest that keeps no leaderboard (a squares grid), counting it as unchanged', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    context.world.contests.set(context.contest.id, { ...context.contest, contestType: ContestType.SQUARES });

    await expect(context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [], contestIds: [context.contest.id] })).resolves.toBe(0);
    expect(context.world.leaderboardSnapshots.rows.size).toBe(1);
  });

  it('drops a stored board that can no longer be shown, so the next read answers why, and counts it', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    // The event moved back before its start: its picks are hidden again.
    context.setNow(BEFORE_START);

    await expect(context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [context.sportEvent.id], contestIds: [] })).resolves.toBe(1);
    expect(context.world.leaderboardSnapshots.rows.size).toBe(0);
  });

  it('drops every stored board that can no longer be shown in one delete, however many there are, and counts each', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    const slotKey = { contestId: context.contest.id, contestSeasonSlotId: 'a covered slot' };
    const defaultKey = { contestId: context.contest.id, contestSeasonSlotId: null };
    jest.spyOn(context.deps.leaderboardSnapshots, 'findKeysByContestsOrEvents').mockResolvedValue([defaultKey, slotKey]);
    const deleteAll = jest.spyOn(context.deps.leaderboardSnapshots, 'deleteAll');
    context.setNow(BEFORE_START);

    await expect(context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [context.sportEvent.id], contestIds: [] })).resolves.toBe(2);
    expect(deleteAll.mock.calls).toEqual([[[defaultKey, slotKey]]]);
  });

  it('fails the rebuild when a board\'s write fails for another reason, so its job is tried again, and keeps the stored board (#3069)', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    const service = calledVia(new ContestService({ ...context.deps, logger: fakeLogger() }), viaMemberRequest);
    jest.spyOn(context.deps.leaderboardSnapshots, 'save').mockRejectedValue(new Error('connection reset'));
    context.setNow(new Date(DURING.getTime() + 60_000));

    await expect(service.rebuildLeaderboardSnapshots({ sportEventIds: [context.sportEvent.id], contestIds: [] })).rejects.toThrow('connection reset');
    expect(context.world.leaderboardSnapshots.rows.size).toBe(1);
  });

  it('computes the board once for two viewers asking together, and both read the one stored version', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    const save = jest.spyOn(context.deps.leaderboardSnapshots, 'save');

    const [first, second] = await Promise.all([
      context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id),
      context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id),
    ]);

    expect(save).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('answers the newer board stored meanwhile when its own write loses to it', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    const newer = { ...expectDefined([...context.world.leaderboardSnapshots.rows.values()].at(0)), version: 7 };
    jest.spyOn(context.deps.leaderboardSnapshots, 'save').mockResolvedValue(null);
    // No current board is read first, so the read computes; then the newer one is read back.
    jest.spyOn(context.deps.leaderboardSnapshots, 'find').mockResolvedValueOnce(null).mockResolvedValueOnce(newer);

    const read = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);

    expect(read.version).toBe(7);
  });

  it('answers its own board as version 1 when its write is refused and no stored board can be read back', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    const stored = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    jest.spyOn(context.deps.leaderboardSnapshots, 'save').mockResolvedValue(null);
    jest.spyOn(context.deps.leaderboardSnapshots, 'find').mockResolvedValue(null);

    const read = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);

    expect(read.version).toBe(1);
    expect(read.board).toEqual(stored.board);
  });

  it('refuses a board of another kind read back in place of the one it wrote', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK);
    jest.spyOn(context.deps.leaderboardSnapshots, 'save').mockResolvedValue(null);
    jest.spyOn(context.deps.leaderboardSnapshots, 'find')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        contestId: context.contest.id,
        contestSeasonSlotId: null,
        boardFormat: LEADERBOARD_BOARD_FORMAT,
        version: 2,
        computedFrom: DURING,
        contestUpdatedAt: T0,
        validUntil: null,
        board: { kind: LeaderboardKind.PICK_EM, board: buildPickEmLeaderboard() },
      });

    await expect(context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id))
      .rejects.toThrow(`Contest ${context.contest.id} stored a PICK_EM board for a BRACKET read`);
  });

  it('answers the next poll from the stored board until a result is saved, then from the board rebuilt with that result', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    const first = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);

    context.play(FINAL_T1_70_66);
    const unsignalled = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    context.setNow(new Date(DURING.getTime() + 60_000));
    await context.contestService.rebuildLeaderboardSnapshots({ sportEventIds: [context.sportEvent.id], contestIds: [] });
    const rebuilt = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);

    // A result no write told of stays off the stored board; the rebuild the write asks for shows it.
    expect(unsignalled).toEqual(first);
    expect(rebuilt.version).toBe(first.version + 1);
    expect(rebuilt.board.finalTotalPoints).toBe(136);
    expect(rebuilt.board.entries.map((row) => [row.entryName, row.points])).toEqual([['Alice', 12], ['Bob', 12], ['Cara', 5]]);
  });

  it('computes again and stores tagged a current row stored before boards were tagged, rather than answering its untagged board', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    const first = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    // A row as the first slice stored it: the board alone, with no kind beside it.
    const [key, row] = expectDefined([...context.world.leaderboardSnapshots.rows.entries()].at(0));
    const untyped: InMemoryLeaderboardSnapshots<unknown> = context.world.leaderboardSnapshots;
    untyped.rows.set(key, { ...row, board: row.board.board });
    context.setNow(new Date(DURING.getTime() + 60_000));

    const read = await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);

    expect(read.version).toBe(first.version + 1);
    expect(read.board).toEqual(first.board);
    expect(expectDefined(context.world.leaderboardSnapshots.rows.get(key)).board.kind).toBe(LeaderboardKind.BRACKET);
  });

  it('stores no board while picks are hidden, so the first read after the start computes it', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);

    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id).catch(() => undefined);

    expect(context.world.leaderboardSnapshots.rows.size).toBe(0);
  });
});

describe('ContestService — roster reads and writes a prediction contest refuses', () => {
  it('refuses the roster leaderboard of a bracket contest with CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup();

    const error = await context.contestService.getLeaderboard(context.contest.id, context.viewer.id).then(() => undefined, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(ContestOperationError);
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

    expect(error).toBeInstanceOf(ContestEntryOperationError);
    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
    expect(contestEntrySlotTiebreaker(expectDefined(context.world.entries.get('entry-alice')), context.entrySlotId)).toBe(140);
  });
});

describe('ContestService.livePositionsOfMany, for one contest', () => {
  const squadOf = (context: ReturnType<typeof setup>, entryId: string) => expectDefined(context.world.entries.get(entryId)).squadId;

  it('places each ranked entry by its squad as the live leaderboard ranks it, ties sharing, and leaves out an entry not submitted', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);

    const positions = (await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id);

    expect(positions).toEqual([
      { squadId: squadOf(context, 'entry-alice'), position: 1 },
      { squadId: squadOf(context, 'entry-bob'), position: 1 },
      { squadId: squadOf(context, 'entry-cara'), position: 3 },
    ]);
  });

  it('gives a cup the stored bracket board\'s places while it is current, rather than computing the board again (#1575)', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id);
    // Cara's place on the stored board only: a computed board would rank her third.
    placeOnStoredBoard(context.world.leaderboardSnapshots, context.contest.id, 'entry-cara', 2);

    expect((await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id)).toContainEqual({ squadId: squadOf(context, 'entry-cara'), position: 2 });
  });

  it('computes the bracket board again, rather than answering from the stored one, when that was stored under an older board format (#1761)', async () => {
    const context = setup();
    context.play(ROUND_ONE_CHALK, ROUND_TWO_CHALK);
    const computed = (await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board;
    // A place only the stored board holds: a read answering from it would show it.
    placeOnStoredBoard(context.world.leaderboardSnapshots, context.contest.id, 'entry-cara', 2);
    storeUnderOlderBoardFormat(context.world.leaderboardSnapshots, context.contest.id);

    expect((await context.contestService.getBracketLeaderboard(context.contest.id, context.viewer.id)).board).toEqual(computed);
    expect([...context.world.leaderboardSnapshots.rows.values()].map((row) => row.boardFormat)).toEqual([LEADERBOARD_BOARD_FORMAT]);
  });

  it('ranks nobody while picks are hidden, rather than refusing, since a contest not under way has no places yet', async () => {
    const context = setup({ contestStatus: ContestStatus.OPEN });
    context.setNow(BEFORE_START);

    expect((await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id)).toEqual([]);
  });

  it('ranks nobody in a squares contest, whose grid has no places until it settles', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, contestType: ContestType.SQUARES });

    expect((await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id)).toEqual([]);
  });

  it('refuses a contest that does not exist with CONTEST_NOT_FOUND', async () => {
    const context = setup();

    await expect(context.contestService.livePositionsOfMany(['contest-missing'])).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
  });
});

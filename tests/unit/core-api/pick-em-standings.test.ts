/**
 * A pick'em contest's weeks and season (#717): each week's submitted entries scored and ranked,
 * frozen when the week settles with its winners, and the season total summed when the last week
 * does. Against the stateful in-memory world, so the tests assert the frozen standings and the
 * leaderboard rows, not the calls.
 *
 * A straight-up pool over two weeks of three games each. Week 1: Alice and Bob each get two right
 * and Cara one; Alice's tiebreaker (40) is closer than Bob's (50) to the Monday game's 41. Week 2:
 * Bob gets all three, Alice two; Cara left it in draft at kickoff, so it scores nothing for her.
 */
import { calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { homeAwayOf, MatchSide, withHomeAway } from '../../support/match-sides';
import { expect, jest } from '@jest/globals';
import type { WeekPollReader } from '@poolmaster/shared/db';
import {
  ContestEntryStatus,
  PredictionVoidReason,
  ContestStatus,
  MatchStatus,
  GamePickBasis,
  PickEmMode,
  ContestType,
  SportEventStatus,
  type ContestEntry,
  type SportEventRoundMatchResults,
  firstCoveredSlotOfEvent,
  TiebreakerKind,
  PickOutcome,
  SeasonSlotStatus,
} from '@poolmaster/shared/domain';
import { loadPickEmPolls, loadPickEmScoring, loadPickEmWeekStandings, PickEmRulesMissingError, type PickEmScoring } from '../../../packages/core-api/src/modules/contests/pick-em-standings';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { ContestOperationError, ContestService, type ComputedLeaderboard } from '../../../packages/core-api/src/modules/contests/service';
import { InMemoryLeaderboardStore } from '../../../packages/core-api/src/modules/contests/leaderboard-cache';
import { SettledBoardParts } from '../../../packages/core-api/src/modules/contests/settled-board-parts';
import { LeaderboardKind } from '@poolmaster/contract';
import { DEFAULT_BOARD } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { fakeSquaresRepo } from '../../support/repo-fakes';
import { testDomainEvents } from '../../support/domain-events';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { weekPollsOf } from '../../support/week-polls';
import { flatMyEntries } from '../../support/my-entries';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

const T0 = new Date('2026-09-01T00:00:00.000Z');
const WEEK_1 = new Date('2026-09-10T20:00:00.000Z');
const WEEK_2 = new Date('2026-09-17T20:00:00.000Z');
const BEFORE_KICKOFF = new Date('2026-09-10T18:00:00.000Z');
const DURING_WEEK_1 = new Date('2026-09-13T21:00:00.000Z');
const DURING_WEEK_2 = new Date('2026-09-20T21:00:00.000Z');
const WEEK_1_SETTLED = new Date('2026-09-15T04:00:00.000Z');
const WEEK_2_SETTLED = new Date('2026-09-22T04:00:00.000Z');
const HOUR = 60 * 60 * 1000;

type Side = 'home' | 'away';

function setup() {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const week1 = world.addSportEvent({ name: 'Week 1', startDate: WEEK_1 });
  const week2 = world.addSportEvent({ name: 'Week 2', startDate: WEEK_2 });
  const weekGames = (start: Date, sportEventId: string, first: number) =>
    [0, 1, 2].map((index) => games.addGame(sportEventId, first + index, new Date(start.getTime() + index * 24 * HOUR)));
  const week1Games = weekGames(WEEK_1, week1.id, 1);
  const week2Games = weekGames(WEEK_2, week2.id, 4);

  const contest = world.addContest(league.id, {
    name: 'Office pick\'em',
    status: ContestStatus.ACTIVE,
    contestType: ContestType.PICK_EM,
    sportEventIds: [week1.id, week2.id],
  });
  world.addConfiguration(contest.id, {
    rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
    tiebreaker: GAME_TOTAL_TIEBREAKER,
  });
  const viewer = world.addUser({ email: 'viewer@example.com' });
  world.addMember(league.id, viewer.id);

  /** The week's entry slot (#2016): where an entry's status and tiebreaker for the week are kept. */
  const slotOf = (sportEventId: string) => expectDefined(entrySlotOfEventInFixture(contest, sportEventId) ?? undefined);
  /** Week 1's covered slot: the week the standings are read for (18.A0). */
  const week1Slot = () => expectDefined(contest.coveredSlots.find((slot) => slot.sportEventId === week1.id));
  const enter = (name: string, weeks: Array<{ sportEventId: string; picks: Array<[SportEventRoundMatchResults, Side]>; tiebreakerValue?: number; submitted: boolean }>) => {
    const squad = world.addSquad(league.id, `${name}'s Pickers`);
    const entry: ContestEntry = {
      id: `entry-${name.toLowerCase()}`, contestId: contest.id, squadId: squad.id, entryNumber: 1, name,
      slots: weeks.map((week): ContestEntry['slots'][number] => ({
        contestSeasonSlotId: slotOf(week.sportEventId),
        status: week.submitted ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT,
        ...(week.tiebreakerValue !== undefined && { tiebreakerValue: week.tiebreakerValue }),
      })),
      createdAt: T0, updatedAt: T0,
    };
    world.entries.set(entry.id, entry);
    for (const week of weeks) {
      for (const [game, side] of week.picks) {
        games.predictions.set(`${entry.id}:${game.id}`, {
          id: `prediction-${entry.id}-${game.id}`, contestEntryId: entry.id, sportEventRoundMatchId: game.id,
          sportEventParticipantId: expectDefined(side === 'home' ? homeAwayOf(game).homeSportEventParticipantId : homeAwayOf(game).awaySportEventParticipantId),
          fedSeasonSeatId: null,
          confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
        });
      }
    }
    return entry;
  };
  const [g1, g2, g3] = week1Games.map((each) => expectDefined(each));
  const [g4, g5, g6] = week2Games.map((each) => expectDefined(each));
  enter('Alice', [
    { sportEventId: week1.id, picks: [[g1, 'home'], [g2, 'home'], [g3, 'home']], tiebreakerValue: 40, submitted: true },
    { sportEventId: week2.id, picks: [[g4, 'home'], [g5, 'home'], [g6, 'away']], tiebreakerValue: 30, submitted: true },
  ]);
  enter('Bob', [
    { sportEventId: week1.id, picks: [[g1, 'home'], [g2, 'away'], [g3, 'away']], tiebreakerValue: 50, submitted: true },
    { sportEventId: week2.id, picks: [[g4, 'home'], [g5, 'home'], [g6, 'home']], tiebreakerValue: 30, submitted: true },
  ]);
  enter('Cara', [
    { sportEventId: week1.id, picks: [[g1, 'away'], [g2, 'away'], [g3, 'away']], tiebreakerValue: 41, submitted: true },
    { sportEventId: week2.id, picks: [[g4, 'home'], [g5, 'home'], [g6, 'home']], submitted: false },
  ]);

  let now = DURING_WEEK_1;
  const leaderboardStore = new InMemoryLeaderboardStore<ComputedLeaderboard>(10);
  const deps = world.contestServiceDeps({
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    ...games.gameReaders(),
    eventField: games.fieldService(),
    participants: games.participantRepo(),
    fieldRows: games.fieldRepo(),
    leaderboardStore,
    settledBoardParts: new SettledBoardParts(10),
    now: () => now,
  });
  const contestService = calledVia(new ContestService(deps), viaMemberRequest);
  const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...games.gameReaders(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);

  const play = (game: SportEventRoundMatchResults, winner: MatchSide | null, homeScore: number, awayScore: number) => {
    games.putMatches([withHomeAway(expectDefined(games.matches.get(game.id)), { status: MatchStatus.COMPLETED, winnerSide: winner, homeScore, awayScore })]);
  };
  // A weekly league's event moves its one slot with it.
  const setEventStatus = (sportEventId: string, status: SportEventStatus) => world.setEventStatus(sportEventId, status);
  const cancel = (game: SportEventRoundMatchResults) => {
    games.putMatches([{ ...expectDefined(games.matches.get(game.id)), status: MatchStatus.CANCELLED }]);
  };
  return {
    world, games, leaderboardStore, contest, week1, week2, viewer, contestService, settlement, slotOf, week1Slot,
    week1Games: { g1, g2, g3 },
    week2Games: { g4, g5, g6 },
    setNow: (when: Date) => { now = when; },
    play,
    cancel,
    setEventStatus,
    /** Week 1: home wins game 1 (24-17), away wins game 2, home wins Monday's game 3, 21-20. */
    playWeek1: () => {
      play(g1, MatchSide.HOME, 24, 17);
      play(g2, MatchSide.AWAY, 10, 13);
      play(g3, MatchSide.HOME, 21, 20);
    },
    /** Week 2: home wins every game; Monday's game 6 ends 17-14. */
    playWeek2: () => {
      play(g4, MatchSide.HOME, 27, 3);
      play(g5, MatchSide.HOME, 20, 10);
      play(g6, MatchSide.HOME, 17, 14);
    },
    leaderboard: (narrowing: { mine?: boolean; search?: string } = {}) => contestService.getPickEmLeaderboard(contest.id, viewer.id, narrowing).then((read) => read.board),
    /** The standings behind the board with the weeks named (every week unless told), as the results emails read them. */
    model: async (toldWeekIds?: readonly string[]) => {
      const stored = expectDefined(await world.contestRepo().findWithDrawById(contest.id) ?? undefined);
      return contestService.pickEmLeaderboardOf(stored, new Set(toldWeekIds ?? stored.coveredSlots.map((slot) => slot.contestSeasonSlotId)));
    },
    /** The weeks being played, as an opened row reads them. */
    liveWeeks: async () => (await contestService.keptBoardOf(contest.id, LeaderboardKind.PICK_EM, DEFAULT_BOARD)).detail,
  };
}

type Context = ReturnType<typeof setup>;

async function settleWeek1(context: Context) {
  context.playWeek1();
  context.setEventStatus(context.week1.id, SportEventStatus.COMPLETED);
  return context.settlement.settleContest(context.contest.id, { settleAt: WEEK_1_SETTLED });
}

async function settleWeek2(context: Context) {
  context.playWeek2();
  context.setEventStatus(context.week2.id, SportEventStatus.COMPLETED);
  return context.settlement.settleContest(context.contest.id, { settleAt: WEEK_2_SETTLED });
}

/** Week 1 scored and ranked as the live board and its settle read it, under `scoring`. */
async function week1Standings(context: Context, scoring: PickEmScoring, polls: WeekPollReader = weekPollsOf([])) {
  const deps = context.world.contestServiceDeps({ predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), polls, ...context.games.gameReaders() });
  return loadPickEmWeekStandings(deps, {
    slot: context.week1Slot(),
    sportEventId: context.week1.id,
    scoring,
    entries: await context.world.entryRepo().findSubmitted(context.contest.id),
    polls: await loadPickEmPolls(deps, scoring, [context.week1.id]),
  });
}

describe('loadPickEmWeekStandings', () => {
  it('scores only the entries that submitted the week, and breaks level points with the tiebreaker closest to the Monday game\'s total', async () => {
    const context = setup();
    context.playWeek1();
    const week = await week1Standings(context, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    expect(week).toMatchObject({ gameCount: 3, tiebreakerActual: 41 });
    expect(week.entries.map((standing) => [standing.entry.name, standing.score.points, standing.tiebreakerValue, standing.displayPosition])).toEqual([
      ['Alice', 2, 40, '1'],
      ['Bob', 2, 50, '2'],
      ['Cara', 1, 41, '3'],
    ]);
  });
});

describe('loadPickEmWeekStandings — a ranked pick\'em (#2165)', () => {
  it('scores and counts only the week\'s slate, the games with a team in the poll\'s top N, and still takes the tiebreaker total from the week\'s last game outside it', async () => {
    const context = setup();
    const { g1, g2 } = context.week1Games;
    context.playWeek1();
    const poll = {
      seasonSlotId: expectDefined(g1.slot.seasonSlotId),
      setAt: T0,
      ranks: new Map([[expectDefined(homeAwayOf(g1).homeSportEventParticipantId ?? undefined), 5], [expectDefined(homeAwayOf(g2).awaySportEventParticipantId ?? undefined), 25]]),
    };
    const week = await week1Standings(context, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: 25 }, weekPollsOf([poll]));

    // Monday's game 3 has no ranked team: Alice's and Bob's picks on it count for nothing.
    expect(week).toMatchObject({ gameCount: 2, tiebreakerActual: 41 });
    expect(week.entries.map((standing) => [standing.entry.name, standing.score.points, standing.displayPosition])).toEqual([
      ['Bob', 2, '1'],
      ['Cara', 1, '2'],
      ['Alice', 1, '3'],
    ]);
  });
});

describe('loadPickEmWeekStandings — games the entry is not asked to pick (#2016)', () => {
  it('scores and counts only the covered games still played in the week, and takes no tiebreaker total from a postponed game or one of a slot the contest does not cover', async () => {
    const context = setup();
    const { g1, g2, g3 } = context.week1Games;
    context.play(g1, MatchSide.HOME, 24, 17);
    // Monday's game, the slot's tiebreaker game, played but in a slot the contest leaves out: were
    // it counted, Alice would score it and the tiebreaker total would be 50. Until the tiebreaker
    // refresh chooses another game, the board has none.
    context.play(g3, MatchSide.HOME, 30, 20);
    const monday = expectDefined(context.games.matches.get(g3.id));
    context.games.putMatches([
      { ...expectDefined(context.games.matches.get(g2.id)), status: MatchStatus.POSTPONED },
      { ...monday, slot: { ...monday.slot, slotDefinitionId: 'slot-definition-not-covered' } },
    ]);

    const week = await week1Standings(context, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    expect(week).toMatchObject({ gameCount: 1, tiebreakerActual: null });
    expect(week.entries.map((standing) => [standing.entry.name, standing.score.points, standing.score.maxPossiblePoints, standing.displayPosition])).toEqual([
      ['Alice', 1, 1, 'T1'],
      ['Bob', 1, 1, 'T1'],
      ['Cara', 0, 0, '3'],
    ]);
  });
});

describe('loadPickEmWeekStandings — a confidence week with a voided game (#2674)', () => {
  it('scores the voided game\'s pick 0 and moves no other value: the played game earns its own value, the one still to play stays possible', async () => {
    const context = setup();
    const { g1, g2, g3 } = context.week1Games;
    const ranked = new Map([[g1.id, 1], [g2.id, 3], [g3.id, 2]]);
    for (const [key, prediction] of context.games.predictions) {
      if (prediction.contestEntryId !== 'entry-alice') continue;
      context.games.predictions.set(key, {
        ...prediction,
        confidence: ranked.get(prediction.sportEventRoundMatchId) ?? null,
        void: prediction.sportEventRoundMatchId === g2.id ? { at: T0, reason: PredictionVoidReason.GAME_POSTPONED } : null,
      });
    }
    context.play(g1, MatchSide.HOME, 24, 17);
    context.games.putMatches([{ ...expectDefined(context.games.matches.get(g2.id)), status: MatchStatus.POSTPONED }]);

    const week = await week1Standings(context, { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    const alice = expectDefined(week.entries.find((standing) => standing.entry.name === 'Alice'));
    // Game 1 won earns its 1; the postponed game's 3 earns nothing; game 3's 2 is still to play.
    expect([alice.score.points, alice.score.maxPossiblePoints]).toEqual([1, 3]);
  });

  it('scores a pick on a game cancelled after it was made 0, moving no other value', async () => {
    const context = setup();
    const { g1, g2, g3 } = context.week1Games;
    const ranked = new Map([[g1.id, 1], [g2.id, 3], [g3.id, 2]]);
    for (const [key, prediction] of context.games.predictions) {
      if (prediction.contestEntryId !== 'entry-alice') continue;
      context.games.predictions.set(key, { ...prediction, confidence: ranked.get(prediction.sportEventRoundMatchId) ?? null });
    }
    context.play(g1, MatchSide.HOME, 24, 17);
    context.games.putMatches([{ ...expectDefined(context.games.matches.get(g2.id)), status: MatchStatus.CANCELLED }]);

    const week = await week1Standings(context, { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    const alice = expectDefined(week.entries.find((standing) => standing.entry.name === 'Alice'));
    expect([alice.score.points, alice.score.maxPossiblePoints]).toEqual([1, 3]);
  });
});

describe('loadPickEmWeekStandings — an entry with no picks', () => {
  it('scores an entry that submitted the week without a pick 0, placed after every entry that scored', async () => {
    const context = setup();
    context.world.entries.set('entry-blank', {
      id: 'entry-blank', contestId: context.contest.id, squadId: 'squad-blank', entryNumber: 1, name: 'Blank',
      slots: [{ contestSeasonSlotId: context.slotOf(context.week1.id), status: ContestEntryStatus.SUBMITTED }], createdAt: T0, updatedAt: T0,
    });
    context.playWeek1();

    const week = await week1Standings(context, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    expect(week.entries.at(-1)).toMatchObject({ entry: { name: 'Blank' }, score: { points: 0, maxPossiblePoints: 0 }, displayPosition: '4' });
  });
});

describe('loadPickEmWeekStandings — entries sharing a place', () => {
  it('lists entries sharing a place by entry number, then name, whatever order they were read in', async () => {
    const context = setup();
    for (const [id, entryNumber, name] of [['entry-zoe-1', 1, 'Zoe'], ['entry-abe-2', 2, 'Abe'], ['entry-abe-1', 1, 'Abe']] as const) {
      context.world.entries.set(id, {
        id, contestId: context.contest.id, squadId: `squad-${id}`, entryNumber, name,
        slots: [{ contestSeasonSlotId: context.slotOf(context.week1.id), status: ContestEntryStatus.SUBMITTED }], createdAt: T0, updatedAt: T0,
      });
    }
    context.playWeek1();

    const week = await week1Standings(context, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null });

    expect(week.entries.slice(3).map((standing) => [standing.entry.name, standing.entry.entryNumber, standing.displayPosition])).toEqual([
      ['Abe', 1, 'T4'],
      ['Zoe', 1, 'T4'],
      ['Abe', 2, 'T4'],
    ]);
  });
});

describe('a pick\'em contest\'s scoring and polls', () => {
  it('reads a pick\'em contest\'s mode, basis, points per win, tiebreaker and top N from its configuration', async () => {
    const context = setup();

    await expect(loadPickEmScoring(context.world.contestServiceDeps(), context.contest.id)).resolves.toMatchObject({
      mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1, tiebreaker: GAME_TOTAL_TIEBREAKER, rankedTopN: null,
    });
  });

  it('refuses a contest with no configuration, or one whose rules are another format\'s, as carrying no pick\'em rules', async () => {
    const context = setup();
    const bracket = context.world.addContest(context.contest.leagueId, { name: 'Office bracket', status: ContestStatus.ACTIVE, contestType: ContestType.BRACKET, sportEventIds: [context.week1.id] });
    context.world.addConfiguration(bracket.id, { rules: { contestType: ContestType.BRACKET } });
    const deps = context.world.contestServiceDeps();

    await expect(loadPickEmScoring(deps, 'contest-with-no-configuration')).rejects.toThrow(PickEmRulesMissingError);
    await expect(loadPickEmScoring(deps, bracket.id)).rejects.toThrow(PickEmRulesMissingError);
  });

  it('reads no polls for a pick\'em with no top N, and the events\' polls for a ranked one', async () => {
    const findForEvents = jest.fn<WeekPollReader['findForEvents']>(async () => []);
    const polls = { ...weekPollsOf(), findForEvents };

    await expect(loadPickEmPolls({ polls }, { rankedTopN: null }, ['week-1'])).resolves.toEqual(new Map());
    expect(findForEvents).not.toHaveBeenCalled();

    await loadPickEmPolls({ polls }, { rankedTopN: 25 }, ['week-1']);
    expect(findForEvents).toHaveBeenCalledWith(['week-1']);
  });
});

describe('ContestSettlementService — a pick\'em week', () => {
  it('freezes each submitted entry\'s points and place for the week, and leaves the contest ACTIVE while a week is still to play', async () => {
    const context = setup();
    const summary = await settleWeek1(context);

    expect(summary).toMatchObject({ slotsSettled: 1, completed: false, standingsUpserted: 0 });
    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    const week1Slot = firstCoveredSlotOfEvent(context.contest, context.week1.id);
    expect(frozen.map((standing) => [standing.contestEntryId, standing.contestSeasonSlotId, standing.totalScore, standing.displayPosition, standing.scoredPickCount]))
      .toEqual(expect.arrayContaining([
        ['entry-alice', week1Slot, 2, '1', 3],
        ['entry-bob', week1Slot, 2, '2', 3],
        ['entry-cara', week1Slot, 1, '3', 3],
      ]));
    expect(frozen).toHaveLength(3);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);
  });

  it('keeps a settled week as it was frozen when a result is corrected and the week settles again', async () => {
    const context = setup();
    await settleWeek1(context);
    context.play(context.week1Games.g2, MatchSide.HOME, 13, 10);
    await context.settlement.settleContest(context.contest.id, { settleAt: WEEK_1_SETTLED });

    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    expect(frozen.find((standing) => standing.contestEntryId === 'entry-bob')?.totalScore).toBe(2);
  });

  it('sums every week into the season total when the last week settles, ranks it and completes the contest', async () => {
    const context = setup();
    await settleWeek1(context);
    const summary = await settleWeek2(context);

    expect(summary).toMatchObject({ slotsSettled: 1, completed: true, standingsUpserted: 3 });
    const season = await context.world.standingRepo().findByContest(context.contest.id);
    expect(season.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition]))
      .toEqual(expect.arrayContaining([
        ['entry-bob', 5, '1'],
        ['entry-alice', 4, '2'],
        ['entry-cara', 1, '3'],
      ]));
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
  });

  it('counts a cancelled week for nothing: it writes no week standings, and the season sums the weeks played', async () => {
    const context = setup();
    await settleWeek1(context);
    context.setEventStatus(context.week2.id, SportEventStatus.CANCELLED);
    await context.settlement.settleContest(context.contest.id, { settleAt: WEEK_2_SETTLED });

    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    expect(frozen.every((standing) => standing.contestSeasonSlotId === firstCoveredSlotOfEvent(context.contest, context.week1.id))).toBe(true);
    const season = await context.world.standingRepo().findByContest(context.contest.id);
    // The season ranks by total alone: Alice and Bob, level on week 1's points, share first place.
    expect(season.find((standing) => standing.contestEntryId === 'entry-alice')).toMatchObject({ totalScore: 2, displayPosition: 'T1' });
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
  });
});

describe('ContestSettlementService — what a pick\'em week saves (#3969)', () => {
  /** Each saved pick of the entry, by game: its result and points, or null with none saved; its saved team is checked on its own. */
  const savedPicks = (context: Context, entryId: string) => Object.fromEntries([...context.games.predictions.values()]
    .filter((pick) => pick.contestEntryId === entryId)
    .map((pick) => [pick.sportEventRoundMatchId, pick.settled === null ? null : { result: pick.settled.result, points: pick.settled.points }]));
  const weekRow = async (context: Context, entryId: string, sportEventId: string) => expectDefined((await context.world.slotStandingRepo().findByContest(context.contest.id))
    .find((row) => row.contestEntryId === entryId && row.contestSeasonSlotId === firstCoveredSlotOfEvent(context.contest, sportEventId)));

  it('saves each pick\'s result and points, the week\'s correct pick count, and the Monday total the tiebreakers ranked against, so the week\'s points are the sum of its picks\'', async () => {
    const context = setup();
    const { g1, g2, g3 } = context.week1Games;
    await settleWeek1(context);

    expect(savedPicks(context, 'entry-alice')).toMatchObject({
      [g1.id]: { result: PickOutcome.CORRECT, points: 1 },
      [g2.id]: { result: PickOutcome.BUSTED, points: 0 },
      [g3.id]: { result: PickOutcome.CORRECT, points: 1 },
    });
    expect(savedPicks(context, 'entry-cara')).toMatchObject({
      [g1.id]: { result: PickOutcome.BUSTED, points: 0 },
      [g2.id]: { result: PickOutcome.CORRECT, points: 1 },
      [g3.id]: { result: PickOutcome.BUSTED, points: 0 },
    });
    const alice = await weekRow(context, 'entry-alice', context.week1.id);
    expect(alice).toMatchObject({ totalScore: 2, correctPickCount: 2, scoredPickCount: 3 });
    expect(context.world.survivorWeeks.size).toBe(0);
    const week1Picks = [g1, g2, g3].map((game) => savedPicks(context, 'entry-alice')[game.id]);
    expect(week1Picks.reduce((sum, pick) => sum + (pick?.points ?? 0), 0)).toBe(alice.totalScore);
    // Monday's game 3 ended 21-20, and the week counted its three games.
    expect(context.world.settledSlots.get(firstCoveredSlotOfEvent(context.contest, context.week1.id) ?? '')).toEqual({ tiebreakerActual: 41, countedGameCount: 3 });
    // Each saved pick stood for the team it named.
    const saved = [...context.games.predictions.values()].filter((pick) => pick.settled !== null);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((pick) => pick.settled?.sportEventParticipantId === pick.sportEventParticipantId)).toBe(true);
  });

  it('saves nothing for a week still to settle, and nothing for the picks of an entry that left the week in draft', async () => {
    const context = setup();
    const { g4 } = context.week2Games;
    await settleWeek1(context);
    expect(savedPicks(context, 'entry-alice')[g4.id]).toBeNull();

    await settleWeek2(context);
    expect(savedPicks(context, 'entry-alice')[g4.id]).toEqual({ result: PickOutcome.CORRECT, points: 1 });
    expect(Object.values(savedPicks(context, 'entry-cara')).filter((pick) => pick === null)).toHaveLength(3);
  });

  it('keeps every saved fact when a score is corrected with no Re-settle, and rewrites the picks, counts, totals and tiebreaker value together on the Re-settle', async () => {
    const context = setup();
    const { g3 } = context.week1Games;
    await settleWeek1(context);
    context.play(g3, MatchSide.AWAY, 20, 24);
    await context.settlement.settleContest(context.contest.id, { settleAt: WEEK_1_SETTLED });

    const week1Slot = context.week1Slot();
    expect(savedPicks(context, 'entry-alice')[g3.id]).toEqual({ result: PickOutcome.CORRECT, points: 1 });
    expect(await weekRow(context, 'entry-alice', context.week1.id)).toMatchObject({ totalScore: 2, correctPickCount: 2 });
    expect(context.world.settledSlots.get(week1Slot.contestSeasonSlotId)?.tiebreakerActual).toBe(41);

    await context.settlement.resettleContest(context.contest.id, { seasonSlotId: week1Slot.seasonSlotId, settleAt: WEEK_1_SETTLED });

    expect(savedPicks(context, 'entry-alice')[g3.id]).toEqual({ result: PickOutcome.BUSTED, points: 0 });
    expect(savedPicks(context, 'entry-cara')[g3.id]).toEqual({ result: PickOutcome.CORRECT, points: 1 });
    expect(await weekRow(context, 'entry-alice', context.week1.id)).toMatchObject({ totalScore: 1, correctPickCount: 1 });
    expect(context.world.settledSlots.get(week1Slot.contestSeasonSlotId)?.tiebreakerActual).toBe(44);
  });

  it('sums the weeks\' correct pick counts into the season standing', async () => {
    const context = setup();
    await settleWeek1(context);
    await settleWeek2(context);

    const season = await context.world.standingRepo().findByContest(context.contest.id);
    expect(season.map((row) => [row.contestEntryId, row.totalScore, row.correctPickCount]))
      .toEqual(expect.arrayContaining([['entry-bob', 5, 5], ['entry-alice', 4, 4], ['entry-cara', 1, 1]]));
  });
});

describe('ContestService.getPickEmLeaderboard', () => {
  /** Each row as the board shows it: name, total, place, picks right and picks winning now. */
  const shown = (board: Awaited<ReturnType<Context['leaderboard']>>) => board.entries.map((entry) => [
    entry.name, entry.totalText, entry.displayPosition,
    ...(entry.standing.kind === LeaderboardKind.PICK_EM ? [entry.standing.correctPickCount, entry.standing.winningInPlayPickCount] : []),
  ]);
  const beforeKickoff = (context: Context) => {
    context.setNow(BEFORE_KICKOFF);
    context.world.contests.set(context.contest.id, { ...context.contest, status: ContestStatus.OPEN });
  };

  it('lists every entry unranked with no points before a week starts, and opens its rows on the first week', async () => {
    const context = setup();
    beforeKickoff(context);

    const leaderboard = await context.leaderboard();
    expect(leaderboard.weeks.map((week) => [week.name, week.started])).toEqual([['Week 1', false], ['Week 2', false]]);
    expect(leaderboard.currentWeekId).toBe(context.slotOf(context.week1.id));
    expect(shown(leaderboard)).toEqual([['Alice', '0', null, 0, null], ['Bob', '0', null, 0, null], ['Cara', '0', null, 0, null]]);
    expect((await context.model()).entries.flatMap((entry) => entry.weeks.map((week) => week.points))).toEqual([null, null, null, null, null, null]);
  });

  it('scores a week under way live from its played games, with no winner until it settles', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);

    expect(shown(await context.leaderboard())).toEqual([['Alice', '1', 'T1', 1, null], ['Bob', '1', 'T1', 1, null], ['Cara', '0', '3', 0, null]]);
    expect((await context.model()).weeks[0]).toMatchObject({ started: true, winnerEntryIds: [] });
  });

  it('counts the picks winning in the games being played, not those of a level game, a finished one or one still to come, and answers no count between games', async () => {
    const context = setup();
    const { g1, g2 } = context.week1Games;
    context.play(g1, MatchSide.HOME, 24, 17);
    const underWay = (homeScore: number, awayScore: number) => context.games.putMatches([withHomeAway(expectDefined(context.games.matches.get(g2.id)), { status: MatchStatus.IN_PROGRESS, winnerSide: null, homeScore, awayScore })]);
    const winning = async () => (await context.leaderboard()).entries.map((entry) => [entry.name, entry.standing.kind === LeaderboardKind.PICK_EM ? entry.standing.winningInPlayPickCount : undefined]);

    // The first game is over and the next has not kicked off: nothing is being played.
    expect(await winning()).toEqual([['Alice', null], ['Bob', null], ['Cara', null]]);

    underWay(3, 10);
    expect(await winning()).toEqual([['Alice', 0], ['Bob', 1], ['Cara', 1]]);

    underWay(10, 10);
    expect(await winning()).toEqual([['Alice', 0], ['Bob', 0], ['Cara', 0]]);

    // The week's last games are over, though it has not settled.
    context.playWeek1();
    expect(await winning()).toEqual([['Alice', null], ['Bob', null], ['Cara', null]]);
  });

  it('stands level until a pick comes true', async () => {
    const context = setup();
    expect((await context.leaderboard()).standsLevel).toBe(true);

    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    expect((await context.leaderboard()).standsLevel).toBe(false);
  });

  it('says to read it again in 30 seconds while the contest is live, and never once it is final', async () => {
    const context = setup();
    const times = async () => (await context.contestService.getPickEmLeaderboard(context.contest.id, context.viewer.id)).times;
    expect(await times()).toEqual({ answeredAt: DURING_WEEK_1, checkAgainAt: new Date(DURING_WEEK_1.getTime() + 30_000) });

    await settleWeek1(context);
    await settleWeek2(context);
    expect((await times()).checkAgainAt).toBeNull();
  });

  it('answers only the entries a search names, each with the place it has on the whole board', async () => {
    const context = setup();
    context.playWeek1();

    expect((await context.leaderboard({ search: 'cara' })).entries.map((entry) => [entry.name, entry.displayPosition])).toEqual([['Cara', '3']]);
  });

  it('marks a settled week\'s winner and adds the next week live to the season total', async () => {
    const context = setup();
    await settleWeek1(context);
    context.setNow(DURING_WEEK_2);
    context.play(context.week2Games.g4, MatchSide.HOME, 27, 3);

    expect(shown(await context.leaderboard())).toEqual([['Alice', '3', 'T1', 3, null], ['Bob', '3', 'T1', 3, null], ['Cara', '1', '3', 1, null]]);
    const model = await context.model();
    expect(model.weeks.map((week) => [week.name, week.winnerEntryIds])).toEqual([['Week 1', ['entry-alice']], ['Week 2', []]]);
    expect(model.entries.map((entry) => [entry.entryName, entry.weeks.map((week) => [week.points, week.displayPosition, week.correctPickCount])])).toEqual([
      ['Alice', [[2, '1', 2], [1, 'T1', 1]]],
      ['Bob', [[2, '2', 2], [1, 'T1', 1]]],
      // Cara left week 2 in draft, so it scores nothing for her.
      ['Cara', [[1, '3', 1], [null, null, null]]],
    ]);
  });

  it('answers a COMPLETED contest from its frozen standings, so a later result correction changes no total or place', async () => {
    const context = setup();
    await settleWeek1(context);
    await settleWeek2(context);
    context.play(context.week2Games.g6, MatchSide.AWAY, 14, 17);

    // No week is being played, so no pick can be winning: that is null, not a 0.
    expect(shown(await context.leaderboard())).toEqual([['Bob', '5', '1', 5, null], ['Alice', '4', '2', 4, null], ['Cara', '1', '3', 1, null]]);
    expect((await context.model()).weeks.map((week) => week.winnerEntryIds)).toEqual([['entry-alice'], ['entry-bob']]);
  });

  it('keeps its board no longer than to the next week\'s own lock, when that is before the week\'s first kickoff, since the lock starts the week', async () => {
    const context = setup();
    await settleWeek1(context);
    const contest = expectDefined(context.world.contests.get(context.contest.id));
    const lock = new Date(WEEK_2.getTime() - 2 * HOUR);
    context.world.contests.set(contest.id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.sportEventId === context.week2.id ? { ...slot, locksAt: lock } : slot)) });
    context.setNow(new Date(lock.getTime() - HOUR));

    expect((await context.leaderboard()).weeks.map((week) => week.started)).toEqual([true, false]);

    const kept = await context.leaderboardStore.find({ contestId: contest.id, kind: LeaderboardKind.PICK_EM, shownSlot: DEFAULT_BOARD });
    expect(kept?.validUntil).toEqual(lock);
  });

  it('keeps its board no longer than to the next kickoff of a week being played, which shows that game\'s picks to every member', async () => {
    const context = setup();
    context.setNow(new Date(WEEK_1.getTime() + HOUR));

    await context.leaderboard();

    const kept = await context.leaderboardStore.find({ contestId: context.contest.id, kind: LeaderboardKind.PICK_EM, shownSlot: DEFAULT_BOARD });
    expect(kept?.validUntil).toEqual(context.week1Games.g2.scheduledDate);
  });

  it('refuses the board of a COMPLETED contest whose settle saved no season standing for an entry it scored, or nothing for a week, rather than working either out', async () => {
    const context = setup();
    await settleWeek1(context);
    await settleWeek2(context);
    context.world.standings.clear();

    await expect(context.leaderboard()).rejects.toThrow(`Completed contest ${context.contest.id} saved no standing for entry entry-alice.`);

    const contest = expectDefined(context.world.contests.get(context.contest.id));
    context.world.contests.set(contest.id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, gamesSettled: false })) });
    await expect(context.leaderboard()).rejects.toThrow(`Completed contest ${context.contest.id} saved nothing for its week ${context.slotOf(context.week1.id)}.`);
  });

  it('moves nothing on a settled week\'s board when its scores are corrected after it settled', async () => {
    const context = setup();
    await settleWeek1(context);
    context.setNow(new Date(WEEK_2.getTime() - HOUR));
    const settled = [await context.leaderboard(), await context.model()];
    const { g1, g2, g3 } = context.week1Games;
    for (const game of [g1, g2, g3]) context.play(game, game === g2 ? MatchSide.HOME : MatchSide.AWAY, 3, 50);

    // The current week is still week 1: its totals, places, picks right and winner are the saved ones.
    expect([await context.leaderboard(), await context.model()]).toEqual(settled);
    expect(settled[0].currentWeekId).toBe(context.slotOf(context.week1.id));
  });

  it('names no winner of a completed week that no entry submitted, since it has nothing to freeze', async () => {
    const context = setup();
    await settleWeek1(context);
    for (const entry of context.world.entries.values()) {
      context.world.entries.set(entry.id, {
        ...entry,
        slots: entry.slots.map((slot) => slot.contestSeasonSlotId === context.slotOf(context.week2.id) ? { ...slot, status: ContestEntryStatus.DRAFT } : slot),
      });
    }
    await settleWeek2(context);

    expect((await context.model()).weeks.map((week) => [week.name, week.winnerEntryIds])).toEqual([['Week 1', ['entry-alice']], ['Week 2', []]]);
  });

  it('lists a cancelled week as cancelled, with no points for any entry', async () => {
    const context = setup();
    await settleWeek1(context);
    context.setEventStatus(context.week2.id, SportEventStatus.CANCELLED);
    await context.settlement.settleContest(context.contest.id, { settleAt: WEEK_2_SETTLED });

    expect((await context.leaderboard()).weeks[1]).toMatchObject({ status: SportEventStatus.CANCELLED });
    const model = await context.model();
    expect(model.weeks[1].winnerEntryIds).toEqual([]);
    expect(model.entries.map((entry) => entry.weeks[1]?.points)).toEqual([null, null, null]);
  });

  it('lists a week called off on its own as cancelled, while the event that plays it goes on', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, coveredSlots: context.contest.coveredSlots.map((slot) => (slot.sportEventId === context.week2.id ? { ...slot, status: SeasonSlotStatus.CANCELLED } : slot)) });

    expect((await context.leaderboard()).weeks.map((week) => week.status === SportEventStatus.CANCELLED)).toEqual([false, true]);
  });

  describe('what it keeps beside its rows for an entry\'s opened row (#4096)', () => {
    it('marks revealed only the picks on games that have kicked off', async () => {
      const context = setup();
      // An hour after the first game kicks off; the second and third are a day and two away.
      context.setNow(new Date(WEEK_1.getTime() + HOUR));
      const { g1, g2, g3 } = context.week1Games;
      context.play(g1, MatchSide.HOME, 24, 17);

      const week = expectDefined((await context.liveWeeks()).get(context.slotOf(context.week1.id)));
      expect(week.picksByEntry.get('entry-cara')?.map((pick) => [pick.sportEventRoundMatchId, pick.outcome, pick.revealed])).toEqual([
        [g1.id, PickOutcome.BUSTED, true], [g2.id, PickOutcome.PENDING, false], [g3.id, PickOutcome.PENDING, false],
      ]);
      expect(week.tiebreakerRevealed).toBe(false);
      expect(week.resultByEntry.get('entry-cara')).toEqual({ displayPosition: '3', totalText: '0' });
    });

    it('holds the week\'s games in kickoff order, each side with its team, score and outcome, and leaves a cancelled game out', async () => {
      const context = setup();
      const { g1, g2, g3 } = context.week1Games;
      context.play(g1, MatchSide.HOME, 24, 17);
      context.cancel(g2);

      const games = [...expectDefined((await context.liveWeeks()).get(context.slotOf(context.week1.id))).games.values()];
      expect(games.map((game) => game.sportEventRoundMatchId)).toEqual([g1.id, g3.id]);
      const { homeSportEventParticipantId, awaySportEventParticipantId } = homeAwayOf(g1);
      expect(games[0].sides.map((side) => [side.team?.sportEventParticipantId, side.homeAway, side.score, side.outcome])).toEqual(expect.arrayContaining([
        [homeSportEventParticipantId, 'HOME', 24, 'WON'],
        [awaySportEventParticipantId, 'AWAY', 17, 'LOST'],
      ]));
      expect(games[0].sides.every((side) => side.team !== null && side.team.name !== '')).toBe(true);
      expect(games[1]).toMatchObject({ kickoffScheduled: true, sides: [{ score: null, outcome: 'PENDING' }, { score: null, outcome: 'PENDING' }] });
    });

    it('keeps a postponed game among the week\'s games, its kickoff no longer scheduled once its time is cleared', async () => {
      const context = setup();
      const { g2 } = context.week1Games;
      context.games.putMatches([{ ...expectDefined(context.games.matches.get(g2.id)), status: MatchStatus.POSTPONED, scheduledDate: null }]);

      const { games } = expectDefined((await context.liveWeeks()).get(context.slotOf(context.week1.id)));
      expect(games.size).toBe(3);
      expect(games.get(g2.id)).toMatchObject({ status: MatchStatus.POSTPONED, kickoffScheduled: false });
    });

    it('moves on once the next week starts, holding nothing of the settled week, and no picks of an entry that left the new one in draft', async () => {
      const context = setup();
      await settleWeek1(context);
      context.setNow(DURING_WEEK_2);

      expect((await context.leaderboard()).currentWeekId).toBe(context.slotOf(context.week2.id));
      const live = await context.liveWeeks();
      expect([...live.keys()]).toEqual([context.slotOf(context.week2.id)]);
      const { picksByEntry } = expectDefined(live.get(context.slotOf(context.week2.id)));
      expect(['entry-alice', 'entry-bob', 'entry-cara'].map((id) => picksByEntry.get(id)?.length ?? 0)).toEqual([3, 3, 0]);
    });

    it('holds no week before one starts, nor once every week has settled', async () => {
      const context = setup();
      beforeKickoff(context);
      expect((await context.liveWeeks()).size).toBe(0);

      const settled = setup();
      await settleWeek1(settled);
      await settleWeek2(settled);
      expect((await settled.liveWeeks()).size).toBe(0);
    });
  });

  it('refuses a contest that is not pick\'em with CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, contestType: ContestType.BRACKET });

    const error = await context.leaderboard().then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(ContestOperationError);
    expect(error).toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });
});

describe('Pick\'em settlement freezes the last live board (#1435)', () => {
  it('freezes the season totals and places, and each week\'s points and places, the live leaderboard showed with every game final', async () => {
    const context = setup();
    await settleWeek1(context);
    context.setNow(DURING_WEEK_2);
    context.playWeek2();
    const live = await context.model();

    await settleWeek2(context);

    const season = [...context.world.standings.values()]
      .sort((left, right) => (left.position ?? Infinity) - (right.position ?? Infinity) || left.contestEntryId.localeCompare(right.contestEntryId))
      .map((row) => [row.contestEntryId, row.totalScore, row.displayPosition]);
    expect(season).toEqual(live.entries.map((entry) => [entry.entryId, entry.totalPoints, entry.displayPosition]));
    const week2 = [...context.world.slotStandings.values()]
      .filter((row) => row.contestSeasonSlotId === firstCoveredSlotOfEvent(context.contest, context.week2.id))
      .sort((left, right) => left.contestEntryId.localeCompare(right.contestEntryId))
      .map((row) => [row.contestEntryId, row.totalScore, row.displayPosition]);
    const liveWeek2 = live.entries
      .flatMap((entry) => entry.weeks.filter((week) => week.contestSeasonSlotId === context.slotOf(context.week2.id) && week.points !== null).map((week) => [entry.entryId, week.points, week.displayPosition]))
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(week2).toEqual(liveWeek2);
  });
});

describe('ContestService.livePositionsOfMany — pick\'em', () => {
  it('ranks nobody in a live pick\'em contest before its first kickoff, so a cup projects nothing from it yet', async () => {
    const context = setup();
    context.setNow(BEFORE_KICKOFF);

    expect((await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id)).toEqual([]);
  });

  it('places each entry by its squad once a week is under way, from its played games', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    const squadOf = (name: string) => expectDefined([...context.world.entries.values()].find((entry) => entry.name === name)).squadId;

    expect((await context.contestService.livePositionsOfMany([context.contest.id])).get(context.contest.id)).toEqual([
      { squadId: squadOf('Alice'), position: 1 },
      { squadId: squadOf('Bob'), position: 1 },
      { squadId: squadOf('Cara'), position: 3 },
    ]);
  });
});

describe('ContestService.listMyLeagueEntries — a live contest\'s places', () => {
  /** A member of Alice's team, with a second entry of the team's that only entered week 2. */
  function onAlicesTeam(context: Context) {
    const { world, games, contest, week1Games: { g1 } } = context;
    const alice = expectDefined(world.entries.get('entry-alice'));
    const teammate = world.addUser({ email: 'teammate@example.com' });
    world.addMember(contest.leagueId, teammate.id);
    world.addSquadMember(alice.squadId, teammate.id);
    const second: ContestEntry = {
      ...alice,
      id: 'entry-alice-2',
      entryNumber: 2,
      name: 'Alice 2',
      slots: [{ contestSeasonSlotId: context.slotOf(context.week1.id), status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 45 }],
    };
    world.entries.set(second.id, second);
    games.predictions.set(`${second.id}:${g1.id}`, {
      id: `prediction-${second.id}-${g1.id}`, contestEntryId: second.id, sportEventRoundMatchId: g1.id,
      sportEventParticipantId: expectDefined(homeAwayOf(g1).awaySportEventParticipantId),
      fedSeasonSeatId: null,
      confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
    });
    const thirdId = 'entry-alice-3';
    world.entries.set(thirdId, {
      ...alice, id: thirdId, entryNumber: 3, name: 'Alice 3',
      slots: [{ contestSeasonSlotId: context.slotOf(context.week2.id), status: ContestEntryStatus.SUBMITTED }],
    });
    return { teammate, entryIds: [alice.id, second.id, thirdId] };
  }

  it('places none of the viewer\'s entries before the first kickoff, and still lists them', async () => {
    const context = setup();
    context.setNow(BEFORE_KICKOFF);
    const { teammate, entryIds } = onAlicesTeam(context);

    const mine = flatMyEntries(await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id));

    expect(mine.entries.map((entry) => entry.id).sort()).toEqual([...entryIds].sort());
    expect(mine.places).toEqual([]);
  });

  it('answers the viewer\'s entries as flat rows, each with its contest and place, and marks as the contest\'s best the one in the lowest position (#3317, #3980)', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    const { teammate } = onAlicesTeam(context);

    const mine = await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id);

    expect(mine.map((entry) => [entry.id, entry.contestId, entry.place?.displayPosition ?? null, entry.isContestBest])).toEqual(expect.arrayContaining([
      ['entry-alice', context.contest.id, 'T1', true],
      ['entry-alice-2', context.contest.id, 'T3', false],
      ['entry-alice-3', context.contest.id, null, false],
    ]));
    expect(mine).toHaveLength(3);
    expect(mine.find((entry) => entry.isContestBest)?.place).toEqual({ entryId: 'entry-alice', position: 1, tied: true, displayPosition: 'T1', isOut: false });
  });

  it('marks none of a contest\'s entries as its best while none of them is ranked yet (#3317)', async () => {
    const context = setup();
    context.setNow(BEFORE_KICKOFF);
    const { teammate } = onAlicesTeam(context);

    const mine = await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id);

    expect(mine.map((entry) => [entry.place, entry.isContestBest])).toEqual(mine.map(() => [null, false]));
  });

  it('names on each entry of a live contest picked week by week the week taking picks now and whether that entry has submitted it, and lets no entry add another once the contest is live (#2641, #3980)', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    const { teammate } = onAlicesTeam(context);

    const mine = await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id);

    const week2 = context.slotOf(context.week2.id);
    expect(mine.map((entry) => entry.openPickSlot?.contestSeasonSlotId)).toEqual(mine.map(() => week2));
    // Alice's third entry submitted week 2 above; the open slot's status is each entry's own.
    expect(mine.find((entry) => entry.id === 'entry-alice-3')?.openPickSlot?.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(mine.map((entry) => entry.canAddEntry)).toEqual(mine.map(() => false));
  });

  it('gives each of the viewer\'s ranked entries the place its leaderboard shows, ties as "T1", and leaves out an entry not ranked yet and other teams\' entries', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    const { teammate } = onAlicesTeam(context);

    const mine = flatMyEntries(await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id));
    const board = await context.leaderboard();

    expect(mine.places).toEqual([
      { entryId: 'entry-alice', position: 1, tied: true, displayPosition: 'T1', isOut: false },
      { entryId: 'entry-alice-2', position: 3, tied: true, displayPosition: 'T3', isOut: false },
    ]);
    const shown = board.entries.filter((entry) => entry.id === 'entry-alice' || entry.id === 'entry-alice-2');
    expect(shown.map((entry) => [entry.id, entry.displayPosition])).toEqual([['entry-alice', 'T1'], ['entry-alice-2', 'T3']]);
  });

  it('gives a row the place the leaderboard shows, after a later result too, since both read the one board (#3114)', async () => {
    const context = setup();
    context.play(context.week1Games.g1, MatchSide.HOME, 24, 17);
    const { teammate } = onAlicesTeam(context);
    await context.leaderboard();
    context.play(context.week1Games.g2, MatchSide.AWAY, 10, 13);

    const mine = flatMyEntries(await context.contestService.listMyLeagueEntries(context.contest.leagueId, teammate.id));
    const board = await context.leaderboard();

    const shown = expectDefined(board.entries.find((entry) => entry.id === 'entry-alice'));
    expect(mine.places.find((place) => place.entryId === 'entry-alice')).toMatchObject({ position: shown.position, displayPosition: shown.displayPosition });
  });
});

/** The pick'em tiebreaker as the templates seed it: the tiebreaker game's total points, 0 to 999. */
const GAME_TOTAL_TIEBREAKER = { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 };

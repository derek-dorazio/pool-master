/**
 * Pick'em scoring (#717): a week's picks scored against its games' results in both modes, the
 * week's tiebreaker game, and the ranking that breaks level points with the tiebreaker.
 */
import { legacyMatch, MatchSide, type HomeAwayFields } from '../../support/match-sides';
import { expect } from '@jest/globals';
import { GamePickBasis, MatchEnding, MatchStatus, PickEmMode, PickOutcome, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { rankPredictionStandings } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/bracket-picks';
import {
  gameTotalPoints,
  isPickWinningNow,
  scoreGamePicks,
  slotTiebreakerGame,
  type GamePick,
  type GamePickScoring,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/game-picks';
import { weekRoundSlot } from '../../support/round-slots';

const T0 = new Date('2026-09-01T00:00:00.000Z');
const SUNDAY = new Date('2026-09-13T17:00:00.000Z');
const MONDAY = new Date('2026-09-15T00:15:00.000Z');

function game(matchNumber: number, overrides: HomeAwayFields & Partial<SportEventRoundMatchResults> = {}): SportEventRoundMatchResults {
  return legacyMatch({
    id: `game-${matchNumber}`,
    sportEventId: 'week-1',
    roundNumber: 1,
    slot: weekRoundSlot(),
    matchNumber,
    homeSportEventParticipantId: `home-${matchNumber}`,
    awaySportEventParticipantId: `away-${matchNumber}`,
    isNeutralSite: false,
    scheduledDate: SUNDAY,
    status: MatchStatus.SCHEDULED,
    winnerSide: null,
    homeScore: null,
    awayScore: null,
    homeShootoutScore: null,
    awayShootoutScore: null, ending: MatchEnding.PLAYED,
    advancesToMatchId: null,
    advancesToSide: null,
    seedGroupId: null,
    seedGroupCode: null,
    seedGroupName: null,
    homeSpread: null,
    completedAt: null,
    periodScores: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

const played = (matchNumber: number, winnerSide: MatchSide | null, homeScore: number, awayScore: number) =>
  game(matchNumber, { status: MatchStatus.COMPLETED, winnerSide, homeScore, awayScore });

const pick = (matchNumber: number, side: 'home' | 'away', confidence: number | null = null): GamePick => ({
  sportEventRoundMatchId: `game-${matchNumber}`,
  sportEventParticipantId: `${side}-${matchNumber}`,
  confidence,
});

/** A week scored from the games' shapes, with their results handed over only against the spread, as its callers do. */
function scoreWeek(games: readonly SportEventRoundMatchResults[], picks: readonly GamePick[], scoring: GamePickScoring) {
  const shapes = games.map(({ games: _games, ...shape }) => shape);
  return scoreGamePicks(shapes, picks, scoring, new Map(scoring.pickBasis === GamePickBasis.AGAINST_THE_SPREAD ? games.map((each) => [each.id, each]) : []));
}

/** Game 1 won by the home team, game 2 by the away team, game 3 a 20-20 tie, game 4 still to play. */
const WEEK = [
  played(1, MatchSide.HOME, 24, 17),
  played(2, MatchSide.AWAY, 10, 13),
  played(3, null, 20, 20),
  game(4, { scheduledDate: MONDAY }),
];

describe('scoreGamePicks — a straight-up week', () => {
  it('earns 1 point for each correct pick and nothing for a lost game or a tie, with the game still to play as the only point left to win', () => {
    const score = scoreWeek(WEEK, [pick(1, 'home'), pick(2, 'home'), pick(3, 'home'), pick(4, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 1, maxPossiblePoints: 2, correctPickCount: 1, decidedPickCount: 3 });
    expect([...score.picks]).toEqual([
      ['game-1', { outcome: PickOutcome.CORRECT, points: 1 }],
      ['game-2', { outcome: PickOutcome.BUSTED, points: 0 }],
      ['game-3', { outcome: PickOutcome.BUSTED, points: 0 }],
      ['game-4', { outcome: PickOutcome.PENDING, points: null }],
    ]);
  });
});

describe('scoreGamePicks — a tied game (#2016: no tie picks)', () => {
  it('earns nothing for either team\'s pick on a game that ended level, straight up', () => {
    const home = scoreWeek(WEEK, [pick(3, 'home')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });
    const away = scoreWeek(WEEK, [pick(3, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(home.picks.get('game-3')).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(away.picks.get('game-3')).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect([home.points, away.points]).toEqual([0, 0]);
  });

  it('earns nothing for a pick on a game that ended level in a confidence week, whatever its value', () => {
    const score = scoreWeek(WEEK, [pick(1, 'home', 1), pick(3, 'home', 3)], { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score.picks.get('game-3')).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(score.points).toBe(1);
  });
});

describe('scoreGamePicks — a confidence week', () => {
  it('earns a correct pick its confidence value, so the most possible adds the values of the picks still pending', () => {
    const score = scoreWeek(WEEK, [pick(1, 'home', 2), pick(2, 'away', 4), pick(3, 'away', 1), pick(4, 'home', 3)], { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 6, maxPossiblePoints: 9, correctPickCount: 2 });
  });

  it('does not score or count a pick on a game no longer in the week, keeping the other picks\' values as submitted', () => {
    // Game 2 was cancelled after the week was submitted, so it is no longer one of the week's games.
    const week = WEEK.filter((each) => each.id !== 'game-2');
    const score = scoreWeek(week, [pick(1, 'home', 2), pick(2, 'away', 4), pick(3, 'away', 1), pick(4, 'home', 3)], { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 2, maxPossiblePoints: 5, decidedPickCount: 2 });
    expect(score.picks.has('game-2')).toBe(false);
  });
});

// #720: margin = home score + home spread - away score; above zero the home team covers.
describe('scoreGamePicks — points per correct pick (#2018)', () => {
  it('earns a correct straight-up pick its points per win, and counts each pending pick at that value toward the most possible', () => {
    const score = scoreWeek(WEEK, [pick(1, 'home'), pick(2, 'home'), pick(3, 'home'), pick(4, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 3 });

    expect(score).toMatchObject({ points: 3, maxPossiblePoints: 6, correctPickCount: 1 });
    expect(score.picks.get('game-1')).toEqual({ outcome: PickOutcome.CORRECT, points: 3 });
  });

  it('earns a correct confidence pick its points per win times its confidence value', () => {
    const score = scoreWeek(WEEK, [pick(1, 'home', 2), pick(2, 'away', 4), pick(3, 'away', 1), pick(4, 'home', 3)], { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 2 });

    expect(score).toMatchObject({ points: 12, maxPossiblePoints: 18, correctPickCount: 2 });
  });
});

describe('isPickWinningNow — a pick on a game being played (#4097)', () => {
  const teamPick = (side: 'home' | 'away') => ({ sportEventParticipantId: `${side}-1` });
  const STRAIGHT_UP = { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 };
  const AGAINST_THE_SPREAD = { ...STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD };
  const standing = (status: MatchStatus, homeScore: number, awayScore: number, homeSpread: number | null = null) => game(1, {
    status, homeScore, awayScore, homeSpread,
    winnerSide: status !== MatchStatus.COMPLETED || homeScore === awayScore ? null : homeScore > awayScore ? MatchSide.HOME : MatchSide.AWAY,
  });

  it.each<[string, GamePickScoring, [number, number, number | null], { home: boolean; away: boolean }]>([
    ['the team ahead', STRAIGHT_UP, [20, 17, -3.5], { home: true, away: false }],
    ['neither team of a level game', STRAIGHT_UP, [20, 20, null], { home: false, away: false }],
    ['the team covering, not the one ahead, against the spread', AGAINST_THE_SPREAD, [20, 17, -3.5], { home: false, away: true }],
    ['neither team of a game standing on the spread', AGAINST_THE_SPREAD, [24, 21, -3], { home: false, away: false }],
  ])('says %s, as the same scores would decide it finished', (_, scoring, [home, away, homeSpread], winning) => {
    const inPlay = standing(MatchStatus.IN_PROGRESS, home, away, homeSpread);
    expect({ home: isPickWinningNow(inPlay, teamPick('home'), scoring), away: isPickWinningNow(inPlay, teamPick('away'), scoring) }).toEqual(winning);

    const correct = (side: 'home' | 'away') => scoreWeek([standing(MatchStatus.COMPLETED, home, away, homeSpread)], [pick(1, side)], scoring).correctPickCount === 1;
    expect({ home: correct('home'), away: correct('away') }).toEqual(winning);
  });

  it('is false for a finished game, whose pick has come true or missed already', () => {
    expect(isPickWinningNow(standing(MatchStatus.COMPLETED, 20, 17), teamPick('home'), STRAIGHT_UP)).toBe(false);
  });
});

describe('scoreGamePicks — a week against the spread', () => {
  const spread = (matchNumber: number, homeSpread: number | null, homeScore: number, awayScore: number) =>
    game(matchNumber, {
      status: MatchStatus.COMPLETED,
      winnerSide: homeScore > awayScore ? MatchSide.HOME : homeScore < awayScore ? MatchSide.AWAY : null,
      homeScore,
      awayScore,
      homeSpread,
    });
  // Game 1: home favoured by 3.5 wins by 3, so the away team covers.
  // Game 2: home underdog at +6.5 loses by 4, so the home team covers.
  // Game 3: home favoured by 3 wins by 3, landing on the spread: a push.
  // Game 4: still to play.
  const ATS_WEEK = [
    spread(1, -3.5, 20, 17),
    spread(2, 6.5, 10, 14),
    spread(3, -3, 24, 21),
    game(4, { homeSpread: -7, scheduledDate: MONDAY }),
  ];

  it('scores the team that covers the spread, not the winner, and a game landing on the spread as a push worth nothing', () => {
    const score = scoreWeek(ATS_WEEK, [pick(1, 'home'), pick(2, 'home'), pick(3, 'home'), pick(4, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 1, maxPossiblePoints: 2, correctPickCount: 1, decidedPickCount: 3 });
    expect([...score.picks]).toEqual([
      ['game-1', { outcome: PickOutcome.BUSTED, points: 0 }],
      ['game-2', { outcome: PickOutcome.CORRECT, points: 1 }],
      ['game-3', { outcome: PickOutcome.PUSH, points: 0 }],
      ['game-4', { outcome: PickOutcome.PENDING, points: null }],
    ]);
  });

  it('refuses to score a completed game whose result it was not handed, rather than calling it a push', () => {
    const scoring = { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 };

    expect(() => scoreGamePicks([spread(1, -3.5, 20, 17)], [pick(1, 'home')], scoring, new Map())).toThrow('game-1');
  });

  it('pushes either side of a game landing on the spread', () => {
    const score = scoreWeek([spread(3, -3, 24, 21)], [pick(3, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect(score.picks.get('game-3')).toEqual({ outcome: PickOutcome.PUSH, points: 0 });
  });

  it('earns a covering pick its confidence value in a confidence pool, a push earning nothing and counting nothing toward the most possible', () => {
    const score = scoreWeek(ATS_WEEK, [pick(1, 'away', 4), pick(2, 'home', 1), pick(3, 'home', 3), pick(4, 'home', 2)], { mode: PickEmMode.CONFIDENCE, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 5, maxPossiblePoints: 7, correctPickCount: 2 });
  });

  it('pushes a played game with no spread or no score, since no side can be said to cover', () => {
    const noSpread = spread(1, null, 20, 17);
    const noScore = game(2, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeSpread: -3 });
    const score = scoreWeek([noSpread, noScore], [pick(1, 'home'), pick(2, 'home')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect([...score.picks.values()]).toEqual([
      { outcome: PickOutcome.PUSH, points: 0 },
      { outcome: PickOutcome.PUSH, points: 0 },
    ]);
  });

  it('pushes a played game missing either team\'s score, since its margin cannot be measured', () => {
    const noHomeScore = game(1, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: null, awayScore: 14, homeSpread: 6.5 });
    const noAwayScore = game(2, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 10, awayScore: null, homeSpread: 6.5 });
    const score = scoreWeek([noHomeScore, noAwayScore], [pick(1, 'home'), pick(2, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect([...score.picks.values()]).toEqual([
      { outcome: PickOutcome.PUSH, points: 0 },
      { outcome: PickOutcome.PUSH, points: 0 },
    ]);
  });

  // #825: a game ended early has no real final score to measure, so its named winner covers.
  it('scores the winner of a walkover as covering, though the game has no score', () => {
    const walkover = (matchNumber: number) => game(matchNumber, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeSpread: -7, ending: MatchEnding.WALKOVER });
    const score = scoreWeek([walkover(1), walkover(2)], [pick(1, 'away'), pick(2, 'home')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect([...score.picks]).toEqual([
      ['game-1', { outcome: PickOutcome.CORRECT, points: 1 }],
      ['game-2', { outcome: PickOutcome.BUSTED, points: 0 }],
    ]);
  });

  it('scores the winner of a retirement or a default as covering, even when its score falls short of the spread', () => {
    // The home team, favoured by 10.5, leads 3-0 when the away team retires, and 7-0 when it defaults.
    const retired = game(1, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 3, awayScore: 0, homeSpread: -10.5, ending: MatchEnding.RETIREMENT });
    const defaulted = game(2, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 7, awayScore: 0, homeSpread: -10.5, ending: MatchEnding.DEFAULT });
    const score = scoreWeek([retired, defaulted], [pick(1, 'home'), pick(2, 'away')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.AGAINST_THE_SPREAD, pointsPerWin: 1 });

    expect([...score.picks]).toEqual([
      ['game-1', { outcome: PickOutcome.CORRECT, points: 1 }],
      ['game-2', { outcome: PickOutcome.BUSTED, points: 0 }],
    ]);
  });

  it('ignores the spread in a pool picked straight up', () => {
    const score = scoreWeek(ATS_WEEK, [pick(1, 'home'), pick(3, 'home')], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 2, correctPickCount: 2 });
  });
});

describe('scoreGamePicks — a pick naming no team', () => {
  it('never comes true straight up, even on a game that ended level with no winner', () => {
    const seatPick: GamePick = { sportEventRoundMatchId: 'game-3', sportEventParticipantId: null, confidence: null };
    const score = scoreWeek([played(3, null, 20, 20)], [seatPick], { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 });

    expect(score).toMatchObject({ points: 0, correctPickCount: 0 });
  });
});

describe('slotTiebreakerGame', () => {
  const naming = (matchNumber: number, tiebreakerMatchId: string | null, seasonSlotId = 'slot-week-1') =>
    game(matchNumber, { slot: { ...weekRoundSlot(), seasonSlotId, tiebreakerMatchId } });

  it('takes the one game its slot names as the slot\'s tiebreaker', () => {
    expect(slotTiebreakerGame([naming(1, 'game-2'), naming(2, 'game-2'), naming(3, 'game-2')])?.id).toBe('game-2');
  });

  it('has none while no game\'s slot names it, or when games of two slots each name one', () => {
    expect(slotTiebreakerGame([naming(1, null), naming(2, null)])).toBeNull();
    expect(slotTiebreakerGame([naming(1, 'game-1', 'slot-week-1'), naming(2, 'game-2', 'slot-week-2')])).toBeNull();
  });
});

describe('gameTotalPoints', () => {
  it('adds both teams\' points of a played game, and has none for a game still to play', () => {
    expect(gameTotalPoints(played(1, MatchSide.HOME, 24, 17))).toBe(41);
    expect(gameTotalPoints(game(4))).toBeNull();
    expect(gameTotalPoints(null)).toBeNull();
  });

  it('has no total for a completed game missing a team\'s score, or one with no teams', () => {
    expect(gameTotalPoints(game(5, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 21, awayScore: null }))).toBeNull();
    expect(gameTotalPoints({ ...played(6, MatchSide.HOME, 24, 17), sides: [] })).toBeNull();
  });
});

describe('rankPredictionStandings — the week\'s tiebreaker', () => {
  const standings = [
    { entryId: 'far', points: 9, tiebreakerValue: 30 },
    { entryId: 'close', points: 9, tiebreakerValue: 44 },
    { entryId: 'none', points: 9, tiebreakerValue: null },
    { entryId: 'top', points: 11, tiebreakerValue: null },
  ];

  it('ranks level points by the tiebreaker closest to the tiebreaker game\'s total, an entry without one after those with one', () => {
    expect(rankPredictionStandings(standings, 41).map((rank) => [rank.entryId, rank.displayPosition])).toEqual([
      ['top', '1'], ['close', '2'], ['far', '3'], ['none', '4'],
    ]);
  });

  it('leaves level points sharing a place until the tiebreaker game is played', () => {
    expect(rankPredictionStandings(standings, null).map((rank) => [rank.entryId, rank.displayPosition])).toEqual([
      ['top', '1'], ['far', 'T2'], ['close', 'T2'], ['none', 'T2'],
    ]);
  });
});

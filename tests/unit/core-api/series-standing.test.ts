import { describe, expect, it } from '@jest/globals';
import { SeriesFormat } from '@poolmaster/contract';
import { MatchStatus } from '@poolmaster/shared/domain';
import { seriesStandingOf, type SeriesGameState, type SeriesMatch } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/series-standing';

/** A best-of-seven series between sides 1 and 2. */
const BEST_OF_SEVEN: SeriesMatch = { slot: { seriesGames: 7, seriesFormat: SeriesFormat.BEST_OF }, sides: [{ sideNumber: 1 }, { sideNumber: 2 }] };

/** Completed Games, each won by the side named, in order. */
const won = (...winners: number[]): SeriesGameState[] => winners.map((winnerSideNumber, index) => ({ id: `g${String(index + 1)}`, gameNumber: index + 1, status: MatchStatus.COMPLETED, winnerSideNumber, sides: [] }));

describe('seriesStandingOf (#1545, #3284 F5)', () => {
  it('counts each side\'s Games won and names the side at four as the winner of a best of seven, and no winner while it is still on', () => {
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 1, 1, 1))).toEqual({ scores: new Map([[1, 4], [2, 1]]), winnerSideNumber: 1, shootoutScores: null, started: true });
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 2))).toEqual({ scores: new Map([[1, 1], [2, 2]]), winnerSideNumber: null, shootoutScores: null, started: true });
  });

  it('counts no win for a Game not completed or ended level, and says a series whose Games are all scheduled has not started', () => {
    const games: SeriesGameState[] = [
      { id: 'g1', gameNumber: 1, status: MatchStatus.IN_PROGRESS, winnerSideNumber: null, sides: [] },
      { id: 'g2', gameNumber: 2, status: MatchStatus.COMPLETED, winnerSideNumber: null, sides: [] },
    ];
    expect(seriesStandingOf(BEST_OF_SEVEN, games)).toEqual({ scores: new Map([[1, 0], [2, 0]]), winnerSideNumber: null, shootoutScores: null, started: true });
    expect(seriesStandingOf(BEST_OF_SEVEN, [{ id: 'g1', gameNumber: 1, status: MatchStatus.SCHEDULED, winnerSideNumber: null, sides: [] }])?.started).toBe(false);
  });

  it('decides a best of seven that went the full seven Games, as seven decided Games fit it', () => {
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 1, 2, 1, 2, 1))?.winnerSideNumber).toBe(1);
  });

  it('counts a Game completed level, or postponed, as no decided Game, so a best of three won 2-1 beside it still fits', () => {
    const bestOfThree: SeriesMatch = { ...BEST_OF_SEVEN, slot: { seriesGames: 3, seriesFormat: SeriesFormat.BEST_OF } };
    const games: SeriesGameState[] = [
      ...won(1, 2),
      { id: 'g-level', gameNumber: 3, status: MatchStatus.COMPLETED, winnerSideNumber: null, sides: [] },
      { id: 'g-postponed', gameNumber: 4, status: MatchStatus.POSTPONED, winnerSideNumber: null, sides: [] },
      { id: 'g-replay', gameNumber: 5, status: MatchStatus.COMPLETED, winnerSideNumber: 1, sides: [] },
    ];

    expect(seriesStandingOf(bestOfThree, games)?.winnerSideNumber).toBe(1);
  });

  it('has started once its first Game is under way, or once a Game is completed with more still to play', () => {
    const scheduled = (gameNumber: number): SeriesGameState => ({ id: `g${String(gameNumber)}`, gameNumber, status: MatchStatus.SCHEDULED, winnerSideNumber: null, sides: [] });
    expect(seriesStandingOf(BEST_OF_SEVEN, [{ ...scheduled(1), status: MatchStatus.IN_PROGRESS }, scheduled(2)])?.started).toBe(true);
    expect(seriesStandingOf(BEST_OF_SEVEN, [...won(1), scheduled(2)])?.started).toBe(true);
  });

  it('answers null for more decided Games than the series can have: a side past four wins, or more than seven decided', () => {
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 1, 1, 1, 1))).toBeNull();
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 1, 2, 1, 2, 1, 2))).toBeNull();
  });
});

/** A tie over two legs between sides 1 and 2, decided on goals (#3839). */
const TWO_LEGS: SeriesMatch = { slot: { seriesGames: 2, seriesFormat: SeriesFormat.AGGREGATE }, sides: [{ sideNumber: 1 }, { sideNumber: 2 }] };

/** A final leg with each side's goals, and each side's shoot-out goals when the leg went to one. */
const leg = (gameNumber: number, goals: [number, number], shootout: [number, number] | null = null): SeriesGameState => ({
  id: `g${String(gameNumber)}`,
  gameNumber,
  status: MatchStatus.COMPLETED,
  winnerSideNumber: goals[0] === goals[1] ? (shootout === null ? null : shootout[0] > shootout[1] ? 1 : 2) : goals[0] > goals[1] ? 1 : 2,
  sides: [{ sideNumber: 1, score: goals[0], shootoutScore: shootout?.[0] ?? null }, { sideNumber: 2, score: goals[1], shootoutScore: shootout?.[1] ?? null }],
});

describe('seriesStandingOf on a tie over legs (#3839)', () => {
  it('decides a tie whose legs were split for the side with more goals over both, scoring each side its goals', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [2, 5]), leg(2, [3, 2])])).toEqual({ scores: new Map([[1, 5], [2, 7]]), winnerSideNumber: 2, shootoutScores: null, started: true });
  });

  it('decides a tie with a leg drawn for the side ahead on goals', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [3, 2]), leg(2, [2, 2])])?.winnerSideNumber).toBe(1);
  });

  it('decides a tie level on goals by the last leg\'s shoot-out, and leaves it undecided while the last leg holds none', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [1, 0]), leg(2, [0, 1], [3, 4])])?.winnerSideNumber).toBe(2);
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [1, 0]), leg(2, [0, 1])])?.winnerSideNumber).toBeNull();
  });

  it('decides nothing until every leg is final, however far ahead a side is', () => {
    const secondUnderWay: SeriesGameState = { ...leg(2, [0, 0]), status: MatchStatus.IN_PROGRESS, winnerSideNumber: null };
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [6, 0]), secondUnderWay])).toEqual({ scores: new Map([[1, 6], [2, 0]]), winnerSideNumber: null, shootoutScores: null, started: true });
  });

  it('scores a tie level on goals and decided by the shoot-out as level, with the shoot-out\'s side as the winner', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [1, 1]), leg(2, [2, 2], [3, 4])])).toEqual({ scores: new Map([[1, 3], [2, 3]]), winnerSideNumber: 2, shootoutScores: new Map([[1, 3], [2, 4]]), started: true });
  });

  it('gives a level tie to whichever side scored more in the last leg\'s shoot-out, and decides nothing on a shoot-out only one side holds or one level', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [0, 2]), leg(2, [2, 0], [5, 3])])?.winnerSideNumber).toBe(1);
    const oneSided: SeriesGameState = { ...leg(2, [2, 0]), sides: [{ sideNumber: 1, score: 2, shootoutScore: 4 }, { sideNumber: 2, score: 0, shootoutScore: null }] };
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [0, 2]), oneSided])?.winnerSideNumber).toBeNull();
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [0, 2]), leg(2, [2, 0], [4, 4])])?.winnerSideNumber).toBeNull();
  });

  it('decides nothing while a leg is final with a side unscored, so a tie is never decided on part of its goals', () => {
    const unscored: SeriesGameState = { ...leg(1, [0, 0]), sides: [{ sideNumber: 1, score: null, shootoutScore: null }, { sideNumber: 2, score: 0, shootoutScore: null }] };
    expect(seriesStandingOf(TWO_LEGS, [unscored, leg(2, [3, 0])])?.winnerSideNumber).toBeNull();
  });

  it('decides nothing on a second leg final while the first is still to be played, however the second went', () => {
    const firstScheduled: SeriesGameState = { ...leg(1, [0, 0]), status: MatchStatus.SCHEDULED, winnerSideNumber: null, sides: [{ sideNumber: 1, score: null, shootoutScore: null }, { sideNumber: 2, score: null, shootoutScore: null }] };
    expect(seriesStandingOf(TWO_LEGS, [firstScheduled, leg(2, [3, 0])])?.winnerSideNumber).toBeNull();
  });

  it('decides nothing on a final leg holding no side\'s score yet', () => {
    const noSides: SeriesGameState = { ...leg(2, [0, 0]), winnerSideNumber: null, sides: [] };
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [2, 0]), noSides])?.winnerSideNumber).toBeNull();
  });

  it('decides nothing on a shoot-out beside the first leg: only the last leg\'s decides a tie', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [1, 1], [5, 4]), leg(2, [0, 0])])?.winnerSideNumber).toBeNull();
  });

  it('finds the Games do not fit a tie with a leg cancelled, which can then never be decided', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [2, 0]), { ...leg(2, [0, 0]), status: MatchStatus.CANCELLED, winnerSideNumber: null }])).toBeNull();
  });

  it('finds the Games do not fit a tie with more legs played than it has', () => {
    expect(seriesStandingOf(TWO_LEGS, [leg(1, [2, 0]), leg(2, [0, 1]), leg(3, [1, 1])])).toBeNull();
  });
});

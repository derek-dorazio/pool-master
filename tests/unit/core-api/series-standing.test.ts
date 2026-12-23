import { describe, expect, it } from '@jest/globals';
import { MatchStatus } from '@poolmaster/shared/domain';
import { seriesStandingOf, type SeriesGameState, type SeriesMatch } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/series-standing';

/** A best-of-seven series between sides 1 and 2. */
const BEST_OF_SEVEN: SeriesMatch = { slot: { seriesGames: 7 }, sides: [{ sideNumber: 1 }, { sideNumber: 2 }] };

/** Completed Games, each won by the side named, in order. */
const won = (...winners: number[]): SeriesGameState[] => winners.map((winnerSideNumber, index) => ({ id: `g${String(index + 1)}`, status: MatchStatus.COMPLETED, winnerSideNumber }));

describe('seriesStandingOf (#1545, #3284 F5)', () => {
  it('counts each side\'s Games won and names the side at four as the winner of a best of seven, and no winner while it is still on', () => {
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 1, 1, 1))).toEqual({ wins: new Map([[1, 4], [2, 1]]), winnerSideNumber: 1, started: true });
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 2))).toEqual({ wins: new Map([[1, 1], [2, 2]]), winnerSideNumber: null, started: true });
  });

  it('counts no win for a Game not completed or ended level, and says a series whose Games are all scheduled has not started', () => {
    const games: SeriesGameState[] = [
      { id: 'g1', status: MatchStatus.IN_PROGRESS, winnerSideNumber: null },
      { id: 'g2', status: MatchStatus.COMPLETED, winnerSideNumber: null },
    ];
    expect(seriesStandingOf(BEST_OF_SEVEN, games)).toEqual({ wins: new Map([[1, 0], [2, 0]]), winnerSideNumber: null, started: true });
    expect(seriesStandingOf(BEST_OF_SEVEN, [{ id: 'g1', status: MatchStatus.SCHEDULED, winnerSideNumber: null }])?.started).toBe(false);
  });

  it('answers null for more decided Games than the series can have: a side past four wins, or more than seven decided', () => {
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 1, 1, 1, 1))).toBeNull();
    expect(seriesStandingOf(BEST_OF_SEVEN, won(1, 2, 1, 2, 1, 2, 1, 2))).toBeNull();
  });
});

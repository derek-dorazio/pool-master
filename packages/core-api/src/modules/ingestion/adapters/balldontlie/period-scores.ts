/**
 * A game's periods as the vendor's games endpoints send them (#2476), read the same way for every
 * league: each period both teams' points are in for, once the feed says it is over. Each mapping
 * hands in its own fields (an NFL game's quarters, a men's college game's halves); nothing here
 * knows a league or counts a sport's periods: the writer checks them against the slot's.
 */

import { PeriodKind, ProviderGameState } from '@poolmaster/shared/domain';
import type { GamePeriodScoreUpdate } from '@poolmaster/shared/dto';

/** One period's points for each team, as the feed sends them: null or absent while it has none. */
export interface FeedPeriod {
  home: number | null | undefined;
  away: number | null | undefined;
}

/** A game's periods as one of the vendor's endpoints sends them. */
export interface FeedPeriods {
  state: ProviderGameState;
  /**
   * The period in play, numbered on from the last period of play into overtime, where the endpoint
   * sends one: every earlier period is over. Absent for an endpoint with none (the NFL's, the World
   * Cup's), whose periods are taken only once the game is FINAL.
   */
  currentPeriod?: number | null;
  /** Its periods of play, in the order played. */
  regular: readonly FeedPeriod[];
  /**
   * Its overtime periods, in the order played: one per overtime where the endpoint sends one each,
   * or one total where it sends one total for every overtime. An endpoint without a current period
   * lists one only where the feed says the game went to overtime.
   */
  overtime: readonly FeedPeriod[];
}

/**
 * A game update's `periodScores` (#2476): the periods the feed says are over, with both teams'
 * points. Every one once the game is FINAL, and before that only those before the period in play,
 * where the endpoint names one. A period with either team's points missing is left out. An overtime
 * is taken only where the game reached it: by the period in play where the endpoint names one,
 * otherwise as the mapping lists it. Left out (an empty object) when no period is, so a game before
 * its start, or a feed sending none, says nothing of the Game's periods.
 */
export function feedPeriodScores(periods: FeedPeriods): { periodScores?: GamePeriodScoreUpdate[] } {
  const over = periodsOver(periods);
  return over.length === 0 ? {} : { periodScores: over };
}

function periodsOver({ state, currentPeriod, regular, overtime }: FeedPeriods): GamePeriodScoreUpdate[] {
  if (state !== ProviderGameState.IN_PROGRESS && state !== ProviderGameState.FINAL) return [];
  const final = state === ProviderGameState.FINAL;
  const current = currentPeriod ?? null;
  // A period's number counted on from the first period of play, overtime included.
  const isOver = (overall: number) => final || (current !== null && current > overall);
  const reached = (overall: number) => current === null || current >= overall;
  const periods = [
    ...regular.map((points, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, overall: index + 1, points })),
    ...overtime.map((points, index) => ({ kind: PeriodKind.OVERTIME, periodNumber: index + 1, overall: regular.length + index + 1, points })),
  ];
  return periods.flatMap(({ kind, periodNumber, overall, points: { home, away } }) => {
    if (home === null || home === undefined || away === null || away === undefined) return [];
    if (!isOver(overall) || !reached(overall)) return [];
    return [{ kind, periodNumber, home, away }];
  });
}

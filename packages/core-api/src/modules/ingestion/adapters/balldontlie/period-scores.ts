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
   * sends one: every earlier period is over. Absent for an endpoint with none (the NFL's), whose
   * periods are taken only once the game is FINAL.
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
 * where the endpoint names one. An overtime is taken only where the game reached it: by the period
 * in play where the endpoint names one, otherwise as the mapping lists it.
 *
 * A feed may send a side that scored nothing in a period as null rather than 0 (the NFL's does,
 * #2612). Once the game is FINAL every period of play was played, so a side with no points sent
 * in one scored none in it; an overtime is played only where the feed sends a side's points in it,
 * and then its other side reads as 0 too. A scoreless overtime (both sides null) is therefore not
 * stored: the feed cannot tell it from one never played, and the fit check counts only periods of
 * play, so its missing row is deliberate, not a lost period. Whether these periods add up to the final score is the
 * game score writer's fit check, which keeps a final that does not add up unstored and raises
 * PERIOD_SCORES_DISAGREE: a null that did not mean 0 is surfaced, never bridged. While the game
 * is in play a period with a side missing is left out, since nothing yet says that side's null is 0.
 *
 * Left out (an empty object) when no period is, so a game before its start, or a feed sending no
 * period's points at all, says nothing of the Game's periods.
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
  if (!periods.some(({ points }) => sent(points.home) || sent(points.away))) return [];
  return periods.flatMap(({ kind, periodNumber, overall, points: { home, away } }) => {
    if (!isOver(overall) || !reached(overall)) return [];
    if (sent(home) && sent(away)) return [{ kind, periodNumber, home, away }];
    // A final's missing side scored nothing: in every period of play, and in an overtime the other side scored in.
    const played = kind === PeriodKind.REGULAR || sent(home) || sent(away);
    return final && played ? [{ kind, periodNumber, home: home ?? 0, away: away ?? 0 }] : [];
  });
}

/** Whether the feed sent a side's points in a period. */
function sent(points: number | null | undefined): points is number {
  return points !== null && points !== undefined;
}

/**
 * A player's composite score in one Game (#2027, plan §5): the weighted sum of their box score
 * under a scoring profile, rounded down once to a whole number. A weight earns `points` for every
 * `perUnits` of its stat ("1 point per 10 yards").
 *
 * The sum is taken in whole numbers over the weights' common denominator, never in floating
 * point: 290 yards at 0.1 a yard is 28.999… in a float, and would round down to 28.
 */

import type { SportStat } from '@poolmaster/shared/domain';

/** One stat a profile counts. */
export interface ScoringWeight {
  stat: SportStat;
  points: number;
  /** How many of the stat earn `points`; at least 1. */
  perUnits: number;
}

/** A player's stats in one Game, by stat; a stat missing counts 0. */
export type PlayerGameStats = Partial<Record<SportStat, number>>;

function greatestCommonDivisor(left: number, right: number): number {
  return right === 0 ? left : greatestCommonDivisor(right, left % right);
}

/** The Game's score under the weights, rounded down. */
export function compositeScore(weights: readonly ScoringWeight[], stats: PlayerGameStats): number {
  const denominator = weights.reduce((common, weight) => (common / greatestCommonDivisor(common, weight.perUnits)) * weight.perUnits, 1);
  const numerator = weights.reduce(
    (sum, weight) => sum + (stats[weight.stat] ?? 0) * weight.points * (denominator / weight.perUnits),
    0,
  );
  return Math.floor(numerator / denominator);
}

/**
 * The points a stat earns over a player's Games under one weight, unrounded: a Clutch Card's stat
 * line shows where a player's points came from. A Game's score rounds down once per Game, so a
 * line can sum to a little more than the player's points.
 */
export function weightedStatPoints(weight: ScoringWeight, value: number): number {
  return (value * weight.points) / weight.perUnits;
}

/** One player's score in one Game. */
export interface PlayerGameScore {
  participantId: string;
  sportEventRoundMatchGameId: string;
  value: number;
}

// poolmaster-allow-test-export: the Clutch Card (#2030) totals a card by it; this slice pins the rule (#2027 Tests) (waits on #3125)
/**
 * Each player's total over the scores given: a card over several slots of one event sums by
 * player, since scores are keyed by player and Game, never by field row.
 */
export function sumScoresByParticipant(scores: readonly PlayerGameScore[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const score of scores) {
    totals.set(score.participantId, (totals.get(score.participantId) ?? 0) + score.value);
  }
  return totals;
}

import { GamePickBasis, ScoringDefinition, type ContestScoring, type ContestScoringSettings, type KnockoutRoundPointsSettings, type PickEmScoring } from '@poolmaster/shared/domain';

/**
 * The scoring a test's configuration holds when the test does not say (#2018): golf's total
 * against par, 8 for an unplayed round. A test that reads how a contest scores passes its own.
 */
export const TEST_SCORING: ContestScoring = {
  scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL,
  settings: { unplayedRoundToPar: 8 },
};

/** Knockout round points scoring a win 1, doubling each round, with no upset bonus. */
export const DOUBLING_KNOCKOUT_SCORING: ContestScoring = {
  scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
  settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 },
};

/** Survivor: correct picks, with no settings (#2018). */
export const CORRECT_PICK_SCORING: ContestScoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null };

/** Squares: a box wins each period, with no settings. */
export const SQUARES_SCORING: ContestScoring = { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN };

/** Pick'em straight up, a correct pick scoring 1 (#2018). */
export const PICK_EM_SCORING: PickEmScoring = {
  scoringDefinition: ScoringDefinition.CORRECT_PICK,
  settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP },
};

/** Pick'em against the spread, a correct pick scoring 1 (#720, #2018). */
export const PICK_EM_ATS_SCORING: PickEmScoring = {
  scoringDefinition: ScoringDefinition.CORRECT_PICK,
  settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD },
};

/** Knockout round points with these settings, as a configuration holds them. */
export function knockoutScoring(settings: KnockoutRoundPointsSettings): ContestScoringSettings {
  return { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings };
}

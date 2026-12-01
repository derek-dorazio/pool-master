/**
 * Which engine serves which contest type (#198). Adding a contest type is adding an engine
 * here; the shared handler does not change. The record is exhaustive (#605): a contest type
 * exists only with its engine, so a new value fails the typecheck until it has one.
 */

import { ContestType, type RosterContestType } from '@poolmaster/shared/domain';
import { budgetPickSelectionEngine } from './budget-pick';
import { randomDrawSelectionEngine } from './random-draw';
import type { SelectionEngine } from './selection-engine';
import { tieredSelectionEngine } from './tiered';

/**
 * Keyed by the type itself, so a second engine for the same type is a duplicate key, which
 * the compiler refuses, rather than a silent overwrite.
 */
const ENGINE_BY_CONTEST_TYPE: Readonly<Record<RosterContestType, SelectionEngine>> = {
  [ContestType.TIERED]: tieredSelectionEngine,
  [ContestType.BUDGET_PICK]: budgetPickSelectionEngine,
  [ContestType.RANDOM_DRAW]: randomDrawSelectionEngine,
  // A Clutch Card picks from tiers (#2030); no sport offers it yet, so no contest reaches this engine
  // until #2030 builds the contest and settles its rules.
  [ContestType.CLUTCH_CARD]: tieredSelectionEngine,
};

/** The engine for a roster contest type; a prediction type's is a `PredictionEngine` (#716). */
export function getSelectionEngine(contestType: RosterContestType): SelectionEngine {
  return ENGINE_BY_CONTEST_TYPE[contestType];
}

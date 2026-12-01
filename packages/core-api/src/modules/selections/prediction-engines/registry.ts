/**
 * Which engine serves which prediction contest type (#716). Exhaustive, as the roster
 * registry is: a prediction type exists only with its engine.
 */

import { ContestType, type PredictionContestType } from '@poolmaster/shared/domain';
import { bracketPredictionEngine } from './bracket';
import { pickEmPredictionEngine } from './pick-em';
import type { PredictionEngine } from './prediction-engine';
import { survivorPredictionEngine } from './survivor';

const ENGINE_BY_CONTEST_TYPE: Readonly<Record<PredictionContestType, PredictionEngine>> = {
  [ContestType.PICK_EM]: pickEmPredictionEngine,
  [ContestType.BRACKET]: bracketPredictionEngine,
  [ContestType.SURVIVOR]: survivorPredictionEngine,
};

export function getPredictionEngine(contestType: PredictionContestType): PredictionEngine {
  return ENGINE_BY_CONTEST_TYPE[contestType];
}

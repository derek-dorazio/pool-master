/**
 * Which engine serves which prediction contest type (#716). Exhaustive, as the roster
 * registry is: a prediction type exists only with its engine.
 */

import { ContestType, gamePickVoidReasonOf, type ContestRoundCoverage, type PredictionContestType, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { contestCoveredGames } from '../../scoring-families/head-to-head/bracket-picks';
import { bracketPredictionEngine } from './bracket';
import { pickEmPredictionEngine } from './pick-em';
import type { PredictionEngine } from './prediction-engine';
import { survivorPredictionEngine } from './survivor';

const ENGINE_BY_CONTEST_TYPE: Readonly<Record<PredictionContestType, PredictionEngine>> = {
  [ContestType.PICK_EM]: pickEmPredictionEngine,
  [ContestType.BRACKET]: bracketPredictionEngine,
  [ContestType.SURVIVOR]: survivorPredictionEngine,
};

/** A prediction contest type's engine; the one lookup. */
export function getPredictionEngine(contestType: PredictionContestType): PredictionEngine {
  return ENGINE_BY_CONTEST_TYPE[contestType];
}

/** The prediction contest types whose picks on a postponed or moved game are voided (#2016). */
export const VOIDING_CONTEST_TYPES: readonly PredictionContestType[] = (Object.keys(ENGINE_BY_CONTEST_TYPE) as PredictionContestType[])
  .filter((contestType) => ENGINE_BY_CONTEST_TYPE[contestType].voidsPicksOfUnplayedGames);

/**
 * The games an entry picks in an event (#2014, #2016): its covered slots' games, never a cancelled
 * one, and in a pool that voids them, never a game postponed or moved to another slot. The pick
 * screen, the submit and the reminders read the week from here.
 */
export function contestPickedGames<Match extends SportEventRoundMatchSchedule>(
  contestType: PredictionContestType,
  matches: readonly Match[],
  coverage: ContestRoundCoverage,
): Match[] {
  const covered = contestCoveredGames(matches, coverage);
  return getPredictionEngine(contestType).voidsPicksOfUnplayedGames
    ? covered.filter((match) => gamePickVoidReasonOf(match) === null)
    : covered;
}

/**
 * The games a confidence pool's values range over (#2674): its covered slots' games, never a
 * cancelled one, and those postponed or moved to another slot included. A voided game keeps its
 * place in the range, so an entry's pick on it keeps its value and scores 0, and a void never
 * leaves the values an entry already gave out of range. An entry's week also counts a game
 * cancelled after the entry gave it a value, which the prediction service adds as the entry's own.
 */
export function contestConfidenceGames<Match extends SportEventRoundMatchStructure>(matches: readonly Match[], coverage: ContestRoundCoverage): Match[] {
  return contestCoveredGames(matches, coverage);
}

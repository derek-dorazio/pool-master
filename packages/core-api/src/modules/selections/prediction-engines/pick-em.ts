/**
 * Pick'em (#716): pick the winner of every game of each week (no tie picks, #2016; a pick on a tied game earns nothing), or the team that covers when the
 * pool is scored against the spread (#720), straight up or ranked by confidence, with a guess of the total points of the game the week's slot names as its tiebreaker (#717, #2048). Each
 * pick locks, and is revealed, at its own game's kickoff; game-picks.ts holds the scoring.
 */

import { PickEmMode, ContestType, isPickEmScoring, type ContestRules, type ContestScoring } from '@poolmaster/shared/domain';
import { predictedSideOf, realSides } from '../../scoring-families/head-to-head/bracket-picks';
import { holderOf } from '../../scoring-families/head-to-head/pick-holder';
import { PickWindow } from '../../contests/entry-window';
import { scoreGamePicks, slotTiebreakerGame, type GamePickScoring } from '../../scoring-families/head-to-head/game-picks';
import { byKickoffThenPlace, PredictionIssueKind, type PredictionEngine, type PickIssue } from './prediction-engine';

/** The contest's pick'em mode, or undefined when its stored rules are not pick'em rules. */
function pickEmMode(configuration: ContestRules | undefined): PickEmMode | undefined {
  return configuration?.contestType === ContestType.PICK_EM ? configuration.mode : undefined;
}

/**
 * How the contest scores its picks: its mode, from its rules; against the spread (#720) or not,
 * and what a correct pick is worth, from its scoring settings (#2018). Undefined for rules that
 * are not pick'em rules. Pick'em rules with no pick'em settings break the invariant every
 * migration and write keeps, as `loadPickEmScoring` refuses them.
 */
function pickEmScoring(configuration: ContestRules | undefined, scoring: ContestScoring | null): GamePickScoring | undefined {
  if (configuration?.contestType !== ContestType.PICK_EM) return undefined;
  if (scoring === null || !isPickEmScoring(scoring)) {
    throw new Error(`A pick'em contest scores by ${scoring?.scoringDefinition ?? 'nothing'} with no pick'em settings`);
  }
  return { mode: configuration.mode, ...scoring.settings };
}

export const pickEmPredictionEngine: PredictionEngine = {
  contestType: ContestType.PICK_EM,
  pickWindow: PickWindow.UNTIL_MATCH_START,
  onePickPerRound: false,
  readsEarlierWeeks: false,
  voidsPicksOfUnplayedGames: true,
  compareGames: byKickoffThenPlace,

  tiebreakerGame({ games }) {
    return slotTiebreakerGame(games);
  },

  resolvePicks({ games, predictions }) {
    const sides = new Map(games.map((game) => [game.id, realSides(game)]));
    const stands = (prediction: (typeof predictions)[number]) => {
      const game = sides.get(prediction.sportEventRoundMatchId);
      return game !== undefined && predictedSideOf(game, holderOf(prediction)) !== null;
    };
    return {
      sides,
      kept: predictions.filter(stands),
      stranded: predictions.filter((prediction) => !stands(prediction)),
    };
  },

  scorePicks({ configuration, games, predictions, scoring, spreadResults }) {
    // A pick'em pool scores by its mode (#717), against the spread or not (#720), and its points
    // per correct pick (#2018).
    const gameScoring = pickEmScoring(configuration, scoring);
    return gameScoring === undefined ? null : scoreGamePicks(games, predictions, gameScoring, spreadResults);
  },

  // The range is confidenceValues' alone; values held by voided picks are the week check's (findWeekIssues).
  acceptsConfidence({ configuration, confidence, confidenceCount }) {
    return confidence === null || this.confidenceValues({ configuration, confidenceCount, heldConfidences: [] }).includes(confidence);
  },

  // A confidence pool ranks its week's games 1 to its count, each value once (#717); a value a voided
  // pick keeps is no other pick's to take (#2674).
  confidenceValues({ configuration, confidenceCount, heldConfidences }) {
    if (pickEmMode(configuration) !== PickEmMode.CONFIDENCE) return [];
    const held = new Set(heldConfidences);
    return Array.from({ length: confidenceCount }, (_, index) => confidenceCount - index).filter((value) => !held.has(value));
  },

  findWeekIssues({ configuration, gameMatchIds, predictions, confidenceCount, heldConfidences }) {
    const issues: PickIssue[] = [];
    const games = new Set(gameMatchIds);
    const picked = predictions.filter((prediction) => games.has(prediction.sportEventRoundMatchId));
    if (picked.length < games.size) {
      issues.push({ kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount: picked.length, gameCount: games.size });
    }
    const mode = pickEmMode(configuration);
    const values = picked.map((prediction) => prediction.confidence);
    // 1 to the confidence count, each once (#2674): a value a voided pick keeps is taken.
    const taken = [...values, ...heldConfidences];
    const confidenceValid = mode === PickEmMode.CONFIDENCE
      ? values.every((value) => value !== null && value >= 1 && value <= confidenceCount)
        && new Set(taken).size === taken.length
      : values.every((value) => value === null);
    if (mode === PickEmMode.CONFIDENCE && values.includes(null)) {
      issues.push({ kind: PredictionIssueKind.CONFIDENCE_MISSING });
    } else if (!confidenceValid) {
      issues.push({ kind: PredictionIssueKind.CONFIDENCE_INVALID });
    }
    return issues;
  },
};

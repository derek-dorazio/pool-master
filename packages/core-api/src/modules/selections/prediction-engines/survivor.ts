/**
 * Survivor (#719): pick one team to win each week, never a team the entry picked in an earlier
 * week. The pick locks, and is revealed, at its game's kickoff; a loss, a tie or a week left
 * unsubmitted puts the entry out (survivor.ts in the head-to-head family holds the season rules).
 * There is no tiebreaker: entries out in the same week share their place.
 *
 * In a playoff (#785) each round of the bracket is a week: the entry submits the event once, with
 * its first round's pick, and holds one pick in each later round, picked once that round's games
 * have their teams. A team picked in one round is used for every other.
 */

import { GamePickBasis, PickEmMode, ContestType } from '@poolmaster/shared/domain';
import { predictedSideOf, realSides } from '../../scoring-families/head-to-head/bracket-picks';
import { holderOf } from '../../scoring-families/head-to-head/pick-holder';
import { PickWindow } from '../../contests/entry-window';
import { scoreGamePicks } from '../../scoring-families/head-to-head/game-picks';
import { byKickoffThenPlace, PredictionIssueKind, type PredictionEngine, type PredictionIssue } from './prediction-engine';

export const survivorPredictionEngine: PredictionEngine = {
  contestType: ContestType.SURVIVOR,
  pickWindow: PickWindow.UNTIL_MATCH_START,
  onePickPerRound: true,
  readsEarlierWeeks: true,
  voidsPicksOfUnplayedGames: true,
  compareGames: byKickoffThenPlace,

  tiebreakerGame() {
    return null;
  },

  resolvePicks({ games, predictions }) {
    const sides = new Map(games.map((game) => [game.id, realSides(game)]));
    const slotOf = new Map(games.map((game) => [game.id, game.slot.seasonSlotId]));
    const valid = (prediction: (typeof predictions)[number]) => {
      const game = sides.get(prediction.sportEventRoundMatchId);
      return game !== undefined
        && predictedSideOf(game, holderOf(prediction)) !== null;
    };
    // Each slot (a week, or a playoff's round) holds one pick: the latest valid one stands, and any other is cleared.
    // A valid pick is on one of the games, and every game has its slot, so the lookup always finds one.
    const latestBySlot = new Map<string | undefined, (typeof predictions)[number]>();
    for (const prediction of predictions.filter(valid)) {
      latestBySlot.set(slotOf.get(prediction.sportEventRoundMatchId), prediction);
    }
    const kept = predictions.filter((prediction) => [...latestBySlot.values()].includes(prediction));
    return { sides, kept, stranded: predictions.filter((prediction) => !kept.includes(prediction)) };
  },

  scorePicks({ games, predictions }) {
    // The week's pick is marked right or wrong as a straight-up pick is, 1 point when its team
    // wins: what the week screen shows. A survivor contest has no scoring settings (#2018): who
    // is still standing is the season read's.
    return scoreGamePicks(games, predictions, { mode: PickEmMode.STRAIGHT_UP, pickBasis: GamePickBasis.STRAIGHT_UP, pointsPerWin: 1 }, new Map());
  },

  acceptsConfidence({ confidence }) {
    return confidence === null;
  },

  confidenceValues() {
    return [];
  },

  findWeekIssues({ gameMatchIds, predictions, season }) {
    const issues: PredictionIssue[] = [];
    if (season?.eliminatedInWeek !== null && season?.eliminatedInWeek !== undefined && season.eliminatedInWeek < season.weekNumber) {
      issues.push({ kind: PredictionIssueKind.ENTRY_ELIMINATED });
    }
    const games = new Set(gameMatchIds);
    const picked = predictions.filter((prediction) => games.has(prediction.sportEventRoundMatchId));
    // The games are the one week's (its covered slot, 18.A0), which holds one pick.
    if (picked.length !== 1) {
      issues.push({ kind: PredictionIssueKind.ONE_PICK_REQUIRED, pickedCount: picked.length });
    }
    const seen = new Set<string>();
    // A survivor pick names a team (a seat pick is a bracket's only, 10h.2f.2).
    for (const team of picked.flatMap((pick) => (pick.sportEventParticipantId === null ? [] : [pick.sportEventParticipantId]))) {
      const participantId = season?.participantIdOf.get(team);
      if (seen.has(team) || (participantId !== undefined && season?.usedTeamSlots.has(participantId) === true)) {
        issues.push({ kind: PredictionIssueKind.TEAM_ALREADY_USED, sportEventParticipantId: team });
      }
      seen.add(team);
    }
    return issues;
  },
};

/**
 * Bracket (#721): pick the winner of every game of one knockout event before it starts, all the
 * way to the final, with a guess of the final's total points as the tiebreaker. A later game's
 * pick is a team the entry picked to get there (bracket-picks.ts holds the rules), and every
 * pick locks, and is revealed, when the event starts.
 */

import { ContestType } from '@poolmaster/shared/domain';
import { PickWindow } from '../../contests/entry-window';
import { bracketTiebreakerGame, resolveBracketPicks, scoreBracketPicks } from '../../scoring-families/head-to-head/bracket-picks';
import { byBracketPlace, PredictionIssueKind, type PredictionEngine, type PredictionIssue } from './prediction-engine';

export const bracketPredictionEngine: PredictionEngine = {
  contestType: ContestType.BRACKET,
  pickWindow: PickWindow.UNTIL_EVENT_START,
  onePickPerRound: false,
  readsEarlierWeeks: false,
  voidsPicksOfUnplayedGames: false,
  compareGames: byBracketPlace,

  tiebreakerGame({ games }) {
    return bracketTiebreakerGame(games);
  },

  acceptsConfidence({ confidence }) {
    return confidence === null;
  },

  confidenceValues() {
    return [];
  },

  resolvePicks({ games, predictions, seedOf, withdrawn, fedSeats, reseedByes }) {
    // Each pick is resolved under a copy that keeps the pick it came from.
    const teamPicks = predictions.map((source) => ({
      sportEventRoundMatchId: source.sportEventRoundMatchId,
      sportEventParticipantId: source.sportEventParticipantId,
      fedSeasonSeatId: source.fedSeasonSeatId,
      source,
    }));
    const resolved = resolveBracketPicks(games, teamPicks, seedOf, withdrawn, fedSeats, reseedByes);
    return {
      sides: resolved.sides,
      kept: resolved.kept.map((pick) => pick.source),
      stranded: resolved.stranded.map((pick) => pick.source),
    };
  },

  scorePicks({ games, predictions, seedOf, withdrawn, fedSeats, scoring }) {
    // A bracket scores with the knockout round values; contest setup refuses any other definition.
    return scoring?.scoringDefinition === 'KNOCKOUT_ROUND_POINTS'
      ? scoreBracketPicks(games, predictions, seedOf, scoring.settings, withdrawn, fedSeats)
      : null;
  },

  findWeekIssues({ gameMatchIds, predictions }) {
    const issues: PredictionIssue[] = [];
    const games = new Set(gameMatchIds);
    const pickedCount = predictions.filter((prediction) => games.has(prediction.sportEventRoundMatchId)).length;
    if (pickedCount < games.size) {
      issues.push({ kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount, gameCount: games.size });
    }
    return issues;
  },
};

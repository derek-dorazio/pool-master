import { displayString } from '@poolmaster/shared/display-strings';
/**
 * The leaderboard's rounds. Every sport's event has rounds, so these are shared by the generic
 * view and by a scoring family's own columns; how a round is named comes from the sport
 * definition, never from a word written here.
 */

import type { RoundName } from '@poolmaster/shared/domain';
import type { ContestLeaderboardResponse } from '@/lib/api';

/**
 * The current-round header cue, or null when there is no round to name yet. Which round the field
 * is on is the API's (`currentRound`); the round is named by the slot it is played in
 * (`useEventRoundNames`, #2006), so it reads the same everywhere.
 */
export function formatCurrentRoundLabel(
  round: ContestLeaderboardResponse['currentRound'],
  roundName: RoundName,
): string | null {
  if (round === null) {
    return null;
  }
  return round.isComplete ? displayString('page.contests.roundsComplete', { round: roundName(round.roundNumber) }) : displayString('page.contests.roundsInProgress', { round: roundName(round.roundNumber) });
}

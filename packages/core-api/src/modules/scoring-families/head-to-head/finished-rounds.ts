/**
 * When a round of games is finished (#877): there is no round-level record, so it is read off the
 * round's games. A round is finished once every one of its games has its result or was cancelled.
 * When its last result went in is the event games reader's `roundCompletedAt` (#2996, #4064), so a
 * later write that touches a decided match (a play-in link, a spread) never moves it.
 */
import { type SportEventRoundMatchStructure, DECIDED_MATCH_STATUSES } from '@poolmaster/shared/domain';

/** Whether round `roundNumber` has games and every one of them is decided: its result is in, or it was cancelled. */
export function isMatchRoundDecided(
  matches: readonly Pick<SportEventRoundMatchStructure, 'roundNumber' | 'status'>[],
  roundNumber: number,
): boolean {
  const games = matches.filter((match) => match.roundNumber === roundNumber);
  return games.length > 0 && games.every((match) => DECIDED_MATCH_STATUSES.includes(match.status));
}

/** The number of the highest round whose every game is decided, or null before any is. */
export function lastFinishedMatchRound(matches: readonly Pick<SportEventRoundMatchStructure, 'roundNumber' | 'status'>[]): number | null {
  const finished = [...new Set(matches.map((match) => match.roundNumber))].filter((roundNumber) => isMatchRoundDecided(matches, roundNumber));
  return finished.length === 0 ? null : Math.max(...finished);
}

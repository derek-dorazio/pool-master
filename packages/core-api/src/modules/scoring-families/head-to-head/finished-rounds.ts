/**
 * When a round of games is finished (#877): there is no
 * round-level record, so it is read off the round's games. A round is finished once every one of
 * its games has its result or was cancelled, and it finished when the last result went in: the
 * latest of its matches' completion times, each read from its Games (`matchCompletedAt`, #2996).
 * A later write that touches a decided match (a play-in link, a spread) never moves it. A round
 * whose every match was cancelled has no result time, so its matches' last write stands in.
 */
import { type SportEventRoundMatchResults, DECIDED_MATCH_STATUSES, matchCompletedAt } from '@poolmaster/shared/domain';
import type { FinishedRound } from '../stroke-play/finished-rounds';


/** Whether round `roundNumber` has games and every one of them is decided: its result is in, or it was cancelled. */
export function isMatchRoundDecided(
  matches: readonly Pick<SportEventRoundMatchResults, 'roundNumber' | 'status'>[],
  roundNumber: number,
): boolean {
  const games = matches.filter((match) => match.roundNumber === roundNumber);
  return games.length > 0 && games.every((match) => DECIDED_MATCH_STATUSES.includes(match.status));
}

/** The highest round whose every game is decided, or null before any is. */
export function lastFinishedMatchRound(
  matches: readonly Pick<SportEventRoundMatchResults, 'roundNumber' | 'status' | 'updatedAt' | 'games'>[],
): FinishedRound | null {
  const roundNumbers = [...new Set(matches.map((match) => match.roundNumber))]
    .sort((left, right) => right - left);
  for (const roundNumber of roundNumbers) {
    if (isMatchRoundDecided(matches, roundNumber)) {
      const games = matches.filter((match) => match.roundNumber === roundNumber);
      const completed = games.flatMap((match) => matchCompletedAt(match)?.getTime() ?? []);
      const times = completed.length > 0 ? completed : games.map((match) => match.updatedAt.getTime());
      return { roundNumber, finishedAt: new Date(Math.max(...times)) };
    }
  }
  return null;
}

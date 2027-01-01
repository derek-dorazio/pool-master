import type { MatchStatus } from '@poolmaster/contract';
import { isMatchDecided } from './match-status';

/**
 * An event's opening round (#3057): the lowest round any of the games read is played in. One
 * computation, read by every reader that needs the first round of a set of games: pick windows, a
 * survivor week, a bracket's first round, the knockout draw. An empty set opens with round 1.
 */

/** The lowest round number among the games, 1 when there are none. */
export function openingRoundNumber(games: readonly { roundNumber: number }[]): number {
  return games.length > 0 ? Math.min(...games.map((game) => game.roundNumber)) : 1;
}

/**
 * The round a set of games is on (#4389): the lowest with a game still to be decided
 * (`isMatchDecided`: a cancelled game is not waited for), so between two rounds it is the next one.
 * Null once every game is decided, and for no games.
 * Don't use for: the round a field of competitors is on, which no game decides (`currentRoundOfField`).
 */
export function currentRoundNumber(games: readonly { roundNumber: number; status: MatchStatus }[]): number | null {
  const toDecide = games.filter((game) => !isMatchDecided(game.status));
  return toDecide.length === 0 ? null : openingRoundNumber(toDecide);
}

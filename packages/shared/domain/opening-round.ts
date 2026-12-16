/**
 * An event's opening round (#3057): the lowest round any of the games read is played in. One
 * computation, read by every reader that needs the first round of a set of games: pick windows, a
 * survivor week, a bracket's first round, the knockout draw. An empty set opens with round 1.
 */

/** The lowest round number among the games, 1 when there are none. */
export function openingRoundNumber(games: readonly { roundNumber: number }[]): number {
  return games.length > 0 ? Math.min(...games.map((game) => game.roundNumber)) : 1;
}

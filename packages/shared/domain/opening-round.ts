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
 * The round a bracket's picks close in when the bracket starts after its event's opening round (a
 * second-chance bracket, #721, #3076): the bracket's own first round, whose first game closes them.
 * Null for a bracket that starts with the event, whose picks close at the event's start. The event's
 * opening round is `openingRoundNumber` of all its games.
 */
export function laterBracketFirstRound(bracketGames: readonly { roundNumber: number }[], eventOpeningRound: number): number | null {
  if (bracketGames.length === 0) return null;
  const firstRound = openingRoundNumber(bracketGames);
  return firstRound > eventOpeningRound ? firstRound : null;
}

/**
 * Moving a vendor's starts (test code): every world brings a wave of games forward the same way,
 * by one shift that keeps their order and the gaps between them.
 */

/** Shifts the games so the earliest starts at `to`, keeping the gaps between them; answers the last start. */
export function shiftStarts<Game>(games: readonly Game[], to: Date, startOf: (game: Game) => Date, moveTo: (game: Game, at: Date) => void): Date {
  if (games.length === 0) return to;
  const starts = games.map((game) => startOf(game).getTime());
  const shift = to.getTime() - Math.min(...starts);
  games.forEach((game, index) => moveTo(game, new Date(starts[index] + shift)));
  return new Date(Math.max(...starts) + shift);
}

import type { SportEventRoundMatchResults, SportEventRoundSlot } from '@poolmaster/shared/domain';

/**
 * `findMovedToSlots` over in-memory matches (#2016): the slot of the match holding the Game each
 * named match's first moved Game was moved to, as the adapter reads it. A match not moved is left out.
 */
export function movedToSlotsOf(matches: readonly SportEventRoundMatchResults[], ids: readonly string[]): Map<string, SportEventRoundSlot> {
  const slotOfGame = new Map(matches.flatMap((match) => match.games.map((game) => [game.id, match.slot] as const)));
  const slots = new Map<string, SportEventRoundSlot>();
  for (const match of matches.filter((row) => ids.includes(row.id))) {
    const slot = match.games.flatMap((game) => (game.movedToGameId === null ? [] : [slotOfGame.get(game.movedToGameId)])).at(0);
    if (slot !== undefined) slots.set(match.id, { ...slot });
  }
  return slots;
}

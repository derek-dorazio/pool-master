import { PrismaSlotProviderMatchType } from '@prisma/client';

/**
 * How a league's selected provider mapping places a Season slot's games, by its definition's
 * mapping match types: the one statement of each rule, which every reader asks.
 */

/**
 * The match types under which a Season slot is placed by confirmed games, never by its window
 * (#2349, #2375): a bowl or a conference title game. The Season read (`placedByConfirmedGames`),
 * the sync's slot list (`restOfPhase`), the slot games read (`confirmable`) and the event field load
 * (its placed games, #2771) all ask it.
 */
export const CONFIRMED_GAMES_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [PrismaSlotProviderMatchType.REST_OF_PHASE];

/** Whether a slot definition's provider mapping of this match type places the slot by confirmed games. */
export function placesByConfirmedGames(matchType: PrismaSlotProviderMatchType): boolean {
  return CONFIRMED_GAMES_MATCH_TYPES.includes(matchType);
}

/**
 * The match types under which a Season slot's games are placed by its date window (#2012): the
 * window is what a root admin sets on it (#2149). The Season read (`placedByWindow`), the sync's
 * slot list (`placedByWindow`, which SLOT_DATES_NEEDED reads, #2771), the feed scope and the window
 * write ask it.
 */
export const WINDOW_PLACED_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [PrismaSlotProviderMatchType.DATE_WINDOW];

/** Whether a slot definition's provider mapping of this match type places the slot by its date window. */
export function placesByWindow(matchType: PrismaSlotProviderMatchType): boolean {
  return WINDOW_PLACED_MATCH_TYPES.includes(matchType);
}

type SlotMapping = { sportLeagueProviderMappingId: string; matchType: PrismaSlotProviderMatchType };

/** Whether any of a slot definition's provider mappings places the slot by its date window under the league's selected mapping. */
export function placedByWindowUnder(selectedProviderMappingId: string | null, mappings: readonly SlotMapping[]): boolean {
  return mappings.some((mapping) => mapping.sportLeagueProviderMappingId === selectedProviderMappingId && placesByWindow(mapping.matchType));
}

/**
 * The windows set on a competition's slots that the selected mapping places by window (#2149): the
 * ones a new window must not overlap, since the sync places a game in the first window holding it.
 * A slot with either end unset has no window yet.
 */
export function windowsPlacedUnder(
  selectedProviderMappingId: string | null,
  slots: ReadonlyArray<{ id: string; windowStartsAt: Date | null; windowEndsAt: Date | null; definition: { key: string; providerMappings: readonly SlotMapping[] } }>,
): Array<{ seasonSlotId: string; key: string; startsAt: Date; endsAt: Date }> {
  return slots.flatMap((slot) => (slot.windowStartsAt === null || slot.windowEndsAt === null || !placedByWindowUnder(selectedProviderMappingId, slot.definition.providerMappings)
    ? []
    : [{ seasonSlotId: slot.id, key: slot.definition.key, startsAt: slot.windowStartsAt, endsAt: slot.windowEndsAt }]));
}

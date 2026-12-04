import { PrismaSlotProviderMatchType } from '@prisma/client';

/**
 * The match types under which a Season slot is placed by confirmed games, never by its window
 * (#2349, #2375): a bowl or a conference title game. The one statement of that rule, which the
 * Season read (`placedByConfirmedGames`), the sync's slot list (`restOfPhase`) and the slot games
 * read (`confirmable`) all ask.
 */
export const CONFIRMED_GAMES_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [PrismaSlotProviderMatchType.REST_OF_PHASE];

/** Whether a slot definition's provider mapping of this match type places the slot by confirmed games. */
export function placesByConfirmedGames(matchType: PrismaSlotProviderMatchType): boolean {
  return CONFIRMED_GAMES_MATCH_TYPES.includes(matchType);
}

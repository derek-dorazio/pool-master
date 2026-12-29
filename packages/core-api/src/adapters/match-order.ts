/**
 * The order an event's games are listed in: round first, then the match's number within its round
 * (#2161). The events owner's, for a reader that lists its own rows by the game each is on, such
 * as an entry's game picks.
 * Don't use for: which game kicks off first; a game's start is asked of the events owner.
 */
import type { Prisma } from '@prisma/client';

export const MATCH_LIST_ORDER = [
  { sportEventRound: { roundNumber: 'asc' } },
  { matchNumber: 'asc' },
] as const satisfies readonly Prisma.SportEventRoundMatchOrderByWithRelationInput[];

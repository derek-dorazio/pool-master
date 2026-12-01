import type { Prisma } from '@prisma/client';

/**
 * The rows of an event's field that compete in it: every row but a player row (#2025), which
 * points at its team's row. Every field check, count, tier, price and read of the field filters
 * by it; only the player rows' own reads and writes leave it out.
 */
export const FIELD_ROWS = { teamSportEventParticipantId: null } as const satisfies Prisma.SportEventParticipantWhereInput;

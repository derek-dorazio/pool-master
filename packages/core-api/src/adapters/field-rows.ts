import type { Prisma } from '@prisma/client';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';

/**
 * The rows of an event's field that compete in it: every row but a player row (#2025), which
 * points at its team's row. Every field check, count, tier, price and read of the field filters
 * by it; only the player rows' own reads and writes leave it out.
 */
export const FIELD_ROWS = { teamSportEventParticipantId: null } as const satisfies Prisma.SportEventParticipantWhereInput;

/**
 * Runs a write of field rows, then forgets the request's remembered field rows, field counts and
 * field results (#2371), whether or not it succeeded: every write to `sport_event_participants` runs inside it.
 */
export function forgettingFieldRows<T>(write: () => Promise<T>): Promise<T> {
  return forgettingReads([ReadMemoKey.sportEventFieldRows, ReadMemoKey.sportEventFieldCount, ReadMemoKey.sportEventFieldResults], write);
}

/**
 * The one writer of a Season slot's status (#3160): it moves only here, by a declared move of
 * `SEASON_SLOT_STATUS_MOVES`, guarded by the statuses it moves from. The slot status repository
 * calls it, and a result writer that works a slot's status out in its own transaction (#3116)
 * calls it there. A slot is created by leaving the column out: the schema default,
 * SCHEDULED, is the first row of the table.
 */

import type { Prisma } from '@prisma/client';
import type { SlotStatusSetBy } from '@poolmaster/shared/db';
import { isSlotStatusSettled, type SeasonSlotStatusMove } from '@poolmaster/shared/domain';
import { resolveSlotNotSettledIn } from './prisma-provider-sync-finding-repository';

/**
 * Moves every one of the slots still in one of the move's `from` statuses, in one guarded write,
 * and answers the ids this call moved: a slot another caller already moved is neither moved nor
 * answered. A root admin's move records `setBy`; any other clears whoever set it last. A move to
 * COMPLETED or CANCELLED settles the slots it moved, so their open SLOT_NOT_SETTLED findings resolve
 * at `movedAt` in the same transaction (#3301): every settle, by its Matches or by hand, comes here.
 * A test slot is never covered (findCoveredSlotsAwaitingSettle), so its settle runs no resolve.
 */
export async function moveSeasonSlotStatus(
  tx: Prisma.TransactionClient,
  seasonSlotIds: readonly string[],
  move: SeasonSlotStatusMove,
  movedAt: Date,
  setBy?: SlotStatusSetBy,
): Promise<string[]> {
  if (seasonSlotIds.length === 0) return [];
  const rows = await tx.sportLeagueSeasonCompetitionSlot.updateManyAndReturn({
    where: { id: { in: [...seasonSlotIds] }, status: { in: [...move.from] } },
    data: { status: move.to, statusSetAt: setBy?.at ?? null, statusSetByUserId: setBy?.userId ?? null },
    select: { id: true, isTestData: true },
  });
  // Only a real slot is covered, so only a real one can hold the finding: a test slot's settle reads nothing more.
  const realSettled = rows.filter((row) => !row.isTestData).map((row) => row.id);
  if (isSlotStatusSettled(move.to)) await resolveSlotNotSettledIn(tx, realSettled, movedAt);
  return rows.map((row) => row.id);
}

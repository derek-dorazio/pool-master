/**
 * The one writer of `ContestEntrySlot.status` (#3160): an entry's status for a slot moves only
 * here, by a declared move of `CONTEST_ENTRY_STATUS_MOVES`, guarded by the statuses it moves
 * from. Every adapter that submits an entry or makes it a draft again calls this inside its own
 * transaction, under the lock it already holds. A row is created by leaving the column out: its
 * default is `CONTEST_ENTRY_INITIAL_STATUS`.
 */

import type { Prisma } from '@prisma/client';
import { CONTEST_ENTRY_INITIAL_STATUS, ContestEntryStatus, type ContestEntryStatusMove } from '@poolmaster/shared/domain';

/** The rows a move is asked of: every row of these entries, or their rows for one slot. */
export interface EntrySlotsToMove {
  contestEntryIds: readonly string[];
  contestSeasonSlotId?: string;
}

/** One entry's row for one slot, with what creating it needs. */
export interface EntrySlotKey {
  contestEntryId: string;
  contestId: string;
  contestSeasonSlotId: string;
}

/** A row a move changed. */
export interface MovedEntrySlot {
  contestEntryId: string;
  contestSeasonSlotId: string;
  status: ContestEntryStatus;
  submittedAt: Date | null;
}

/**
 * Moves every row asked of that is still in one of the move's `from` statuses, in one guarded
 * write, and answers the rows this call moved: a row another caller already moved is neither
 * moved nor answered. `submittedAt` is `at` for a move to SUBMITTED and cleared for one to DRAFT.
 * Cases:
 * - every-slot: every row of the entries asked of, as a draw submits entries that keep one row each
 * - one-slot: the entries' rows for one slot only, as a member's week is submitted or made a draft
 */
export async function moveEntrySlotStatus(
  tx: Prisma.TransactionClient,
  slots: EntrySlotsToMove,
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot[]> {
  if (slots.contestEntryIds.length === 0) return [];
  return tx.contestEntrySlot.updateManyAndReturn({
    where: {
      contestEntryId: { in: [...slots.contestEntryIds] },
      ...(slots.contestSeasonSlotId !== undefined && { contestSeasonSlotId: slots.contestSeasonSlotId }),
      status: { in: [...move.from] },
    },
    data: { status: move.to, submittedAt: move.to === ContestEntryStatus.SUBMITTED ? at : null },
    select: { contestEntryId: true, contestSeasonSlotId: true, status: true, submittedAt: true },
  });
}

/**
 * `moveEntrySlotStatus` for one entry's row for one slot, which may not be written yet: an entry
 * with no row for the slot stands in the initial status, so a move from that status first writes
 * the row and then moves it. Answers the row as moved, or null when this call moved nothing.
 */
export async function moveEntrySlotStatusOf(
  tx: Prisma.TransactionClient,
  slot: EntrySlotKey,
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot | null> {
  const asked = { contestEntryIds: [slot.contestEntryId], contestSeasonSlotId: slot.contestSeasonSlotId };
  const moved = (await moveEntrySlotStatus(tx, asked, move, at)).at(0);
  if (moved !== undefined) return moved;
  if (!(move.from as readonly ContestEntryStatus[]).includes(CONTEST_ENTRY_INITIAL_STATUS)) return null;
  const { count } = await tx.contestEntrySlot.createMany({ data: [slot], skipDuplicates: true });
  if (count === 0) return null;
  return (await moveEntrySlotStatus(tx, asked, move, at)).at(0) ?? null;
}

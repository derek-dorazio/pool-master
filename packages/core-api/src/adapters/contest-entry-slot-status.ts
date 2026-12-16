/**
 * The one writer of `ContestEntrySlot.status` (#3160): an entry's status for a slot moves only
 * here, by a declared move of `CONTEST_ENTRY_STATUS_MOVES`, guarded by the statuses it moves
 * from. Every adapter that submits an entry or makes it a draft again calls this inside its own
 * transaction, under the lock it already holds. A row is created by leaving the column out: its
 * default is `CONTEST_ENTRY_INITIAL_STATUS`.
 */

import type { Prisma } from '@prisma/client';
import { CONTEST_ENTRY_INITIAL_STATUS, ContestEntryStatus, type ContestEntryStatusMove } from '@poolmaster/shared/domain';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/**
 * An entry that has entered its contest: one of its slots is submitted. A draft is not an entry
 * until it submits (#481). The one filter every entered count and the yet-to-enter list read.
 */
export const SUBMITTED_ENTRY_WHERE = {
  slots: { some: { status: ContestEntryStatus.SUBMITTED } },
} as const satisfies Prisma.ContestEntryWhereInput;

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
  tx: RepositoryTransactionClient,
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
  tx: RepositoryTransactionClient,
  slot: EntrySlotKey,
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot | null> {
  const asked = { contestEntryIds: [slot.contestEntryId], contestSeasonSlotId: slot.contestSeasonSlotId };
  const moved = (await moveEntrySlotStatus(tx, asked, move, at)).at(0);
  if (moved !== undefined) return moved;
  if (!(move.from as readonly ContestEntryStatus[]).includes(CONTEST_ENTRY_INITIAL_STATUS)) return null;
  const { count } = await createEntrySlots(tx, [slot]);
  if (count === 0) return null;
  return (await moveEntrySlotStatus(tx, asked, move, at)).at(0) ?? null;
}

/** An entry's row for a slot to create, with the tiebreaker a roster contest keeps on it. */
export interface EntrySlotCreate extends EntrySlotKey {
  tiebreakerValue?: number | null;
}

/**
 * Creates a new entry's rows, each in the initial status (the column's default). Answers them as
 * `select` picks them.
 */
export function createEntrySlotsAndReturn<S extends Prisma.ContestEntrySlotSelect>(
  db: RepositoryClient | RepositoryTransactionClient,
  slots: readonly EntrySlotCreate[],
  select: S,
) {
  return db.contestEntrySlot.createManyAndReturn({ data: [...slots], select });
}

/**
 * Writes the tiebreaker on every row of one entry, which a roster contest keeps on its one row
 * (#2016); their statuses do not move. Answers the unsent statement.
 */
export function writeEntryTiebreaker(db: RepositoryClient | RepositoryTransactionClient, contestEntryId: string, tiebreakerValue: number | null): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.contestEntrySlot.updateMany({ where: { contestEntryId }, data: { tiebreakerValue } });
}

/**
 * Writes the entries' rows for these slots that are not written yet, each in the initial status
 * (the column's default); a row already written is left as it is.
 */
export function createEntrySlots(db: RepositoryClient | RepositoryTransactionClient, slots: readonly EntrySlotKey[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.contestEntrySlot.createMany({ data: [...slots], skipDuplicates: true });
}

/**
 * Writes an entry's tiebreaker on its row for the slot, creating the row in the initial status
 * when it is not written yet; its status does not move. Answers the row as `select` picks it.
 */
export function writeEntrySlotTiebreaker<S extends Prisma.ContestEntrySlotSelect>(
  db: RepositoryClient | RepositoryTransactionClient,
  slot: EntrySlotKey,
  tiebreakerValue: number | null,
  select: S,
) {
  return db.contestEntrySlot.upsert({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: slot.contestEntryId, contestSeasonSlotId: slot.contestSeasonSlotId } },
    create: { ...slot, tiebreakerValue },
    update: { tiebreakerValue },
    select,
  });
}

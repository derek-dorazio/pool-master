/**
 * The one writer of `ContestEntrySlot.status` (#3160): an entry's status for a slot moves only
 * here, by a declared move of `CONTEST_ENTRY_STATUS_MOVES`, guarded by the statuses it moves
 * from. Every adapter that submits an entry or makes it a draft again calls this inside its own
 * transaction, under the lock it already holds. A row is created by leaving the column out: its
 * default is `CONTEST_ENTRY_INITIAL_STATUS`.
 */

import type { Prisma } from '@prisma/client';
import { CONTEST_ENTRY_INITIAL_STATUS, ContestEntryStatus, type ContestEntryStatusMove, type EnteredBy } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient } from '../core/repository-client';

/**
 * The one table these write, on the client or on the caller's own transaction. The whole client's
 * table goes from here when the last adapter that passes it is built by the contests owner (#3995).
 */
type EntrySlotTable = Pick<RepositoryClient, 'contestEntrySlot'> | Pick<ClientFor<'contests'>, 'contestEntrySlot'>;

/**
 * An entry that has entered its contest: one of its slots is submitted. A draft is not an entry
 * until it submits (#481). Where a contest type enters another way, ask `ENTERED_ENTRY_WHERE`.
 */
export const SUBMITTED_ENTRY_WHERE = {
  slots: { some: { status: ContestEntryStatus.SUBMITTED } },
} as const satisfies Prisma.ContestEntryWhereInput;

/**
 * An entry that has entered an open contest, by what enters one of its type (`enteredBy`): the
 * filter of the entry list's entered count and of the yet-to-enter list.
 */
export const ENTERED_ENTRY_WHERE = {
  SUBMITTING: SUBMITTED_ENTRY_WHERE,
  HOLDING_A_BOX: { squares: { some: {} } },
  JOINING: {},
} as const satisfies Readonly<Record<EnteredBy, Prisma.ContestEntryWhereInput>>;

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
 * The one guarded write both moves make: the rows `slots` names that are still in one of the
 * move's `from` statuses, answered as moved. A row another caller already moved is neither moved
 * nor answered. `submittedAt` is `at` for a move to SUBMITTED and cleared for one to DRAFT.
 */
function moveSlotRows(
  tx: EntrySlotTable,
  slots: Pick<Prisma.ContestEntrySlotWhereInput, 'contestEntryId' | 'contestSeasonSlotId'>,
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot[]> {
  return tx.contestEntrySlot.updateManyAndReturn({
    where: { ...slots, status: { in: [...move.from] } },
    data: { status: move.to, submittedAt: move.to === ContestEntryStatus.SUBMITTED ? at : null },
    select: { contestEntryId: true, contestSeasonSlotId: true, status: true, submittedAt: true },
  });
}

/**
 * Moves every row these entries hold, on every slot: a draw or a deal submits all its entries at
 * once, and each keeps one row. Answers the rows this call moved.
 *
 * Don't use for a member's own submit or a week made a draft again: `moveEntrySlotStatusOf` moves
 * one entry's row for one slot and leaves its other weeks as they are.
 */
export async function moveEntrySlotStatus(
  tx: EntrySlotTable,
  contestEntryIds: readonly string[],
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot[]> {
  if (contestEntryIds.length === 0) return [];
  return moveSlotRows(tx, { contestEntryId: { in: [...contestEntryIds] } }, move, at);
}

/**
 * Moves one entry's row for one slot, as its owner submits a week or makes it a draft again. The
 * row may not be written yet: an entry with no row for the slot stands in the initial status, so a
 * move from that status first writes the row and then moves it. Answers the row as moved, or null
 * when this call moved nothing.
 *
 * Don't use for a draw or a deal: `moveEntrySlotStatus` submits all their entries in one write.
 */
export async function moveEntrySlotStatusOf(
  tx: EntrySlotTable,
  slot: EntrySlotKey,
  move: ContestEntryStatusMove,
  at: Date,
): Promise<MovedEntrySlot | null> {
  const asked = { contestEntryId: slot.contestEntryId, contestSeasonSlotId: slot.contestSeasonSlotId };
  const moved = (await moveSlotRows(tx, asked, move, at)).at(0);
  if (moved !== undefined) return moved;
  if (!(move.from as readonly ContestEntryStatus[]).includes(CONTEST_ENTRY_INITIAL_STATUS)) return null;
  const { count } = await createEntrySlots(tx, [slot]);
  if (count === 0) return null;
  return (await moveSlotRows(tx, asked, move, at)).at(0) ?? null;
}

/**
 * Records that one entry's picks for one slot changed at `at`, on its row for the slot; its status
 * and tiebreaker do not move. A slot with no row yet is a draft no leaderboard ranks: nothing is written.
 *
 * Don't use beside `moveEntrySlotStatusOf` or `writeEntrySlotTiebreaker`: each writes the row, and
 * so its time, itself.
 */
export async function markEntrySlotChanged(tx: EntrySlotTable, slot: Omit<EntrySlotKey, 'contestId'>, at: Date): Promise<void> {
  await tx.contestEntrySlot.updateMany({ where: slot, data: { updatedAt: at } });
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
  db: EntrySlotTable,
  slots: readonly EntrySlotCreate[],
  select: S,
) {
  return db.contestEntrySlot.createManyAndReturn({ data: [...slots], select });
}

/**
 * Writes the tiebreaker on every row of one entry, which a roster contest keeps on its one row
 * (#2016); their statuses do not move. Answers the unsent statement.
 */
export function writeEntryTiebreaker(db: EntrySlotTable, contestEntryId: string, tiebreakerValue: number | null): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.contestEntrySlot.updateMany({ where: { contestEntryId }, data: { tiebreakerValue } });
}

/**
 * Writes the entries' rows for these slots that are not written yet, each in the initial status
 * (the column's default); a row already written is left as it is.
 */
export function createEntrySlots(db: EntrySlotTable, slots: readonly EntrySlotKey[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.contestEntrySlot.createMany({ data: [...slots], skipDuplicates: true });
}

/**
 * Writes an entry's tiebreaker on its row for the slot, creating the row in the initial status
 * when it is not written yet; its status does not move. Answers the row as `select` picks it.
 */
export function writeEntrySlotTiebreaker<S extends Prisma.ContestEntrySlotSelect>(
  db: EntrySlotTable,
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

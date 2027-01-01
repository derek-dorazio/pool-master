/** An event slot's valuation rows as they are written and mapped, for the valuation repository and the field's save, which sets a row's tier with it. */

import type { Prisma } from '@prisma/client';
import type { ValuedSlot } from '@poolmaster/shared/db';
import type { SportEventSlotParticipantValuation } from '@poolmaster/shared/domain';
import type { TransactionClientFor } from '../composition/model-owners';
import type { RepositoryTransactionClient } from '../core/repository-client';

/** The valuation rows inside a caller's transaction: the events owner's, or the field repository's until it moves to that owner (#3993). */
type ValuationRows = Pick<TransactionClientFor<'events'>, 'sportEventSlotParticipantValuation' | 'sportEventSlotParticipantPrice'> | Pick<RepositoryTransactionClient, 'sportEventSlotParticipantValuation' | 'sportEventSlotParticipantPrice'>;

/** A row's price for contests of `rosterSize` picks (#4428), at most one; none for null, a contest that picks without prices. */
export function pricesForPicks(rosterSize: number | null) {
  return { where: { rosterSize: rosterSize ?? { in: [] } }, select: { price: true }, take: 1 } satisfies Prisma.SportEventSlotParticipantValuation$pricesArgs;
}

/** A field row's valuation in one slot's set, by its keys. */
export function valuedRow(slot: ValuedSlot, sportEventParticipantId: string) {
  return { sportEventId: slot.sportEventId, sportEventSlotId: slot.id, sportEventParticipantId };
}

/** A change to one field row's valuation in one slot's set: its tier columns. */
export type ValuationChange = ReturnType<typeof valuedRow> & Partial<Pick<
  Prisma.SportEventSlotParticipantValuationUncheckedCreateInput,
  'sportEventSlotTierId' | 'tierOrderIndex' | 'tierAssignedSource'
>>;

/**
 * Writes each field row's valuation change in a fixed number of statements, plus one per row an
 * override is kept on (#1252, #3287). Prisma has no update of many rows to different values, so
 * a changed row nothing points at is read, deleted and inserted again with the change applied,
 * keeping its id, its creation time, the columns the change leaves alone and its prices, which its
 * delete takes with it. A row a root admin's
 * override is keyed by (standing or closed: its key refuses the delete) is updated in place
 * instead. A row with no valuation in the slot's set yet gets one. Runs inside the caller's
 * transaction.
 */
export async function rewriteValuations(tx: ValuationRows, changes: readonly ValuationChange[]): Promise<void> {
  // A row changed twice in one slot keeps the later change, as two upserts in a row would leave it.
  const changesBySlot = new Map<string, Map<string, ValuationChange>>();
  for (const change of changes) {
    const slotChanges = changesBySlot.get(change.sportEventSlotId) ?? new Map<string, ValuationChange>();
    slotChanges.set(change.sportEventParticipantId, { ...slotChanges.get(change.sportEventParticipantId), ...change });
    changesBySlot.set(change.sportEventSlotId, slotChanges);
  }
  if (changesBySlot.size === 0) return;
  const found = await tx.sportEventSlotParticipantValuation.findMany({
    where: {
      OR: [...changesBySlot].map(([sportEventSlotId, slotChanges]) => ({
        sportEventSlotId,
        sportEventParticipantId: { in: [...slotChanges.keys()] },
      })),
    },
    // Every column a rewritten row keeps, and its prices; its update time is the rewrite's own.
    omit: { updatedAt: true },
    include: { prices: { omit: { updatedAt: true } } },
    relationLoadStrategy: 'join',
  });
  const existing = found.map(({ prices, ...columns }) => ({ prices, columns }));
  const held = await deleteFreeValuations(tx, existing.map(({ columns }) => columns.id));
  const existingBySlot = new Map<string, Map<string, (typeof existing)[number]['columns']>>();
  for (const { columns: row } of existing) {
    const slotRows = existingBySlot.get(row.sportEventSlotId) ?? new Map<string, (typeof existing)[number]['columns']>();
    slotRows.set(row.sportEventParticipantId, row);
    existingBySlot.set(row.sportEventSlotId, slotRows);
  }
  const rows = [...changesBySlot.values()].flatMap((slotChanges) => [...slotChanges.values()]).map((change) => ({ change, before: existingBySlot.get(change.sportEventSlotId)?.get(change.sportEventParticipantId) }));
  await tx.sportEventSlotParticipantValuation.createMany({
    data: rows.flatMap(({ change, before }) => {
      if (before === undefined) return [change];
      if (held.has(before.id)) return [];
      return [{ ...before, ...change }];
    }),
  });
  await tx.sportEventSlotParticipantPrice.createMany({ data: existing.flatMap(({ prices, columns }) => (held.has(columns.id) ? [] : prices)) });
  await updateHeldValuations(tx, rows.flatMap(({ change, before }) => (before !== undefined && held.has(before.id) ? [{ id: before.id, change }] : [])));
}

/**
 * Deletes these valuations but for those a root admin's override is keyed by, and answers the ids
 * of the ones left (#3287). They are read again only when the delete left any, which few writes do.
 */
async function deleteFreeValuations(tx: ValuationRows, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const { count } = await tx.sportEventSlotParticipantValuation.deleteMany({ where: { id: { in: [...ids] }, adminOverrides: { none: {} } } });
  if (count === ids.length) return new Set();
  const left = await tx.sportEventSlotParticipantValuation.findMany({ where: { id: { in: [...ids] } }, select: { id: true } });
  return new Set(left.map((row) => row.id));
}

/** Writes the change of each row an override is keyed by in place, each its own values (waits on #2834): only the rows a root admin ever overrode, a handful at most. */
async function updateHeldValuations(tx: ValuationRows, rows: ReadonlyArray<{ id: string; change: ValuationChange }>): Promise<void> {
  for (const row of rows) await updateHeldValuation(tx, row);
}

/** One held row's change, written in place: its keys stay as they are. */
async function updateHeldValuation(tx: ValuationRows, { id, change }: { id: string; change: ValuationChange }): Promise<void> {
  // Only the values the change names: its event, slot and row keys stay as they are.
  const { sportEventSlotTierId, tierOrderIndex, tierAssignedSource } = change;
  await tx.sportEventSlotParticipantValuation.update({ where: { id }, data: {
    ...(sportEventSlotTierId === undefined ? {} : { sportEventSlotTierId }),
    ...(tierOrderIndex === undefined ? {} : { tierOrderIndex }),
    ...(tierAssignedSource === undefined ? {} : { tierAssignedSource }),
  } });
}

export function toValuation(row: Prisma.SportEventSlotParticipantValuationGetPayload<object>): SportEventSlotParticipantValuation {
  return {
    id: row.id,
    sportEventSlotId: row.sportEventSlotId,
    sportEventParticipantId: row.sportEventParticipantId,
    sportEventSlotTierId: row.sportEventSlotTierId,
    tierOrderIndex: row.tierOrderIndex,
    tierAssignedSource: row.tierAssignedSource,
    priceAssignedSource: row.priceAssignedSource,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

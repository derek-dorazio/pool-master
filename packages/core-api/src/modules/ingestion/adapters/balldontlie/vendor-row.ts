/**
 * A vendor's rows read one by one (#4494): each through its reader's mapping, and one that cannot be
 * read as the FAILED row its sync run keeps, named as far as the vendor's row names itself.
 */

import { z } from 'zod';
import { ProviderCode, SyncRowFailureReason, SyncWriteDisposition } from '@poolmaster/shared/domain';
import type { FailedSyncRow } from '../../core/sync-write-diagnostics';
import { BalldontlieContractError, type UnreadVendorRow, type VendorRows } from './balldontlie-client';
import { participantFeedId } from './participant-feed-id';

/**
 * Each row through `toRead`: a row its mapping refuses as breaking the vendor's contract is unread
 * too, beside the rows its schema refused. Any other error is ours, and ends the read.
 */
export function readEachRow<Row, Read>({ rows, unread }: VendorRows<Row>, toRead: (row: Row) => Read): VendorRows<Read> {
  const read: VendorRows<Read> = { rows: [], unread: [...unread] };
  for (const row of rows) {
    try {
      read.rows.push(toRead(row));
    } catch (error) {
      if (!(error instanceof BalldontlieContractError)) throw error;
      read.unread.push({ raw: row, issues: error.issues });
    }
  }
  return read;
}

/** The name parts a vendor player may carry, in any league's shape; a part that does not read is left out. */
const namePart = z.string().min(1).optional().catch(undefined);
const vendorPlayerSchema = z.object({
  id: z.number().int().optional().catch(undefined),
  display_name: namePart,
  name: namePart,
  first_name: namePart,
  last_name: namePart,
});

/**
 * The FAILED row of a vendor row about a player: `playerOf` says where the row nests them, and their
 * id and name are on it where that much could be read.
 */
export function failedPlayerRow(
  entityType: FailedSyncRow['entityType'],
  { raw, issues }: UnreadVendorRow,
  playerOf: (raw: Readonly<Record<string, unknown>>) => unknown,
): FailedSyncRow {
  const player = vendorPlayerSchema.safeParse(playerOf(fieldsOf(raw))).data;
  const name = player?.display_name ?? player?.name ?? [player?.first_name, player?.last_name].filter((part) => part !== undefined).join(' ');
  return {
    ...unreadRow(entityType, issues),
    ...(player?.id !== undefined && { externalId: participantFeedId(player.id) }),
    ...(name !== '' && { name }),
  };
}

/** The FAILED row of a vendor row that could not be read, naming nothing yet. */
export function unreadRow(entityType: FailedSyncRow['entityType'], issues: readonly string[]): FailedSyncRow {
  return { entityType, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: issues.join('; '), providerCode: ProviderCode.BALLDONTLIE };
}

/** A raw row's fields by name; none when it is no object. */
export function fieldsOf(raw: unknown): Readonly<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).safeParse(raw).data ?? {};
}

import type { FeedRows, SyncWriteDiagnostics, WrittenSyncRow } from '../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { SyncWriteDisposition } from '@poolmaster/shared/domain';

/** A provider's read in which every row could be read. */
export const allRead = <Row>(rows: readonly Row[]): FeedRows<Row> => ({ rows: [...rows], failedRows: [] });

/** The change rows of the provider's rows a write used: those it could not read name no row of ours. */
export const writtenRowsOf = (diagnostics: SyncWriteDiagnostics): WrittenSyncRow[] =>
  diagnostics.rows.filter((row) => row.disposition !== SyncWriteDisposition.FAILED);

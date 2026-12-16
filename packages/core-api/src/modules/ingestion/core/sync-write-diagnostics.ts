/** What a sync write changed, counted for the run ledger and the Activity grid. */

import type { ProviderCode } from '@poolmaster/shared/domain';
import { AutoWriteDecision } from '../../admin-overrides/decide-auto-write';

/**
 * What a sync did with one row. The last three are about a value a root admin entered (#3281):
 * HELD, the feed's differing value was kept out by a standing correction; ENTRY_REPLACED, the
 * feed's value replaced a fill; ENTRY_AGREED, the feed sent the admin's value and the override
 * closed. The feed's write after an admin removed their override is a plain UPDATED: the sync
 * meets no override there.
 * A record for the run's reader: nothing reads a disposition to decide anything.
 */
export type SyncWriteDisposition = 'UNCHANGED' | 'CREATED' | 'UPDATED' | 'DELETED' | 'HELD' | 'ENTRY_REPLACED' | 'ENTRY_AGREED';

/** The change row of a value whose standing override an automatic write met, by what the write decided. */
export const OVERRIDE_DISPOSITIONS = {
  [AutoWriteDecision.WRITE]: 'UPDATED',
  [AutoWriteDecision.KEEP_ENTRY]: 'HELD',
  [AutoWriteDecision.CLOSE_ENTRY_AND_WRITE]: 'ENTRY_REPLACED',
  [AutoWriteDecision.CLOSE_ENTRY_AGREED]: 'ENTRY_AGREED',
} as const satisfies { readonly [Decision in AutoWriteDecision]: SyncWriteDisposition };

export interface SyncWriteDetailRow {
  id: string;
  entityType: string;
  disposition: SyncWriteDisposition;
  providerCode?: ProviderCode;
  externalId?: string;
  participantExternalId?: string;
  internalId?: string;
  name?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface SyncWriteDiagnostics {
  summary: {
    total: number;
    unchanged: number;
    created: number;
    updated: number;
    deleted: number;
  };
  rows: SyncWriteDetailRow[];
}

/** Diagnostics of a sync write that changed nothing. */
export const emptySyncWriteDiagnostics = (): SyncWriteDiagnostics => ({
  summary: {
    total: 0,
    unchanged: 0,
    created: 0,
    updated: 0,
    deleted: 0,
  },
  rows: [],
});

/** Counts a sync write's changed rows by kind of change. */
export function summarizeSyncWriteRows(rows: SyncWriteDetailRow[]): SyncWriteDiagnostics {
  const summary = emptySyncWriteDiagnostics().summary;
  for (const row of rows) {
    summary.total += 1;
    switch (row.disposition) {
      // The stored value stayed: the admin's, held or agreed with.
      case 'HELD':
      case 'ENTRY_AGREED':
      case 'UNCHANGED':
        summary.unchanged += 1;
        break;
      case 'CREATED':
        summary.created += 1;
        break;
      // The feed's value was written over the admin's.
      case 'ENTRY_REPLACED':
      case 'UPDATED':
        summary.updated += 1;
        break;
      case 'DELETED':
        summary.deleted += 1;
        break;
    }
  }

  return { summary, rows };
}

/** Adds two sync writes' diagnostics together. */
export function mergeSyncWriteDiagnostics(
  diagnostics: Array<SyncWriteDiagnostics | undefined>,
): SyncWriteDiagnostics {
  return summarizeSyncWriteRows(diagnostics.flatMap((diagnostic) => diagnostic?.rows ?? []));
}

/** A sync run's stats from its write diagnostics, as the run ledger stores them. */
export function syncWriteStats(
  diagnostics: SyncWriteDiagnostics | undefined,
): Record<string, number> {
  if (!diagnostics) {
    return {};
  }

  return {
    writeRows: diagnostics.summary.total,
    writeUnchanged: diagnostics.summary.unchanged,
    writeCreated: diagnostics.summary.created,
    writeUpdated: diagnostics.summary.updated,
    writeDeleted: diagnostics.summary.deleted,
  };
}

/**
 * The rows a sync wrote (#1861): created, updated and deleted. A feed that reports no writes
 * wrote none: every feed that writes reports its diagnostics.
 */
export function syncChangedRows(diagnostics: SyncWriteDiagnostics | undefined): number {
  if (!diagnostics) return 0;
  const { created, updated, deleted } = diagnostics.summary;
  return created + updated + deleted;
}

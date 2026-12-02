/** What a sync write changed, counted for the run ledger and the Activity grid. */

export type SyncWriteDisposition = 'UNCHANGED' | 'CREATED' | 'UPDATED' | 'DELETED';

export interface SyncWriteDetailRow {
  id: string;
  entityType: string;
  disposition: SyncWriteDisposition;
  providerId?: string;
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
      case 'UNCHANGED':
        summary.unchanged += 1;
        break;
      case 'CREATED':
        summary.created += 1;
        break;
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

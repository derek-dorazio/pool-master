/** What a sync write changed, counted for the run ledger and the Activity grid. */

import { SyncWriteDisposition, type ProviderCode, type SyncWriteSubject } from '@poolmaster/shared/domain';
import { AutoWriteDecision } from '../../admin-overrides/decide-auto-write';

/** The change row of a value whose standing override an automatic write met, by what the write decided. */
export const OVERRIDE_DISPOSITIONS = {
  [AutoWriteDecision.WRITE]: SyncWriteDisposition.UPDATED,
  [AutoWriteDecision.KEEP_ENTRY]: SyncWriteDisposition.HELD,
  [AutoWriteDecision.CLOSE_ENTRY_AND_WRITE]: SyncWriteDisposition.ENTRY_REPLACED,
  [AutoWriteDecision.CLOSE_ENTRY_AGREED]: SyncWriteDisposition.ENTRY_AGREED,
} as const satisfies { readonly [Decision in AutoWriteDecision]: SyncWriteDisposition };

/** What every change row carries, whatever its kind. */
interface SyncWriteRowFacts {
  disposition: SyncWriteDisposition;
  providerCode?: ProviderCode;
  externalId?: string;
  participantExternalId?: string;
  internalId?: string;
  name?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/**
 * One row a sync read (#3283 slice 3a): what it did with it, and the row's kind. A NOT_MATCHED row
 * is the provider's alone: it names the provider's id and name, and no row of ours. A row about a
 * root admin's override names the override by its own id beside the row it stands on
 * (`internalId`); no row carries an id of its own, and none is built from its parts.
 */
export type SyncWriteDetailRow = SyncWriteRowFacts & (
  | { entityType: Exclude<SyncWriteSubject, typeof SyncWriteSubject.ADMIN_OVERRIDE> }
  | { entityType: typeof SyncWriteSubject.ADMIN_OVERRIDE; adminOverrideId: string }
);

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
      // The stored value stayed: the admin's, held or agreed with; its year is over; or nothing of ours held the provider's row.
      case 'YEAR_CLOSED':
      case 'NOT_MATCHED':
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
      case 'WITHDRAWN':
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
export function mergeSyncWriteDiagnostics(diagnostics: readonly SyncWriteDiagnostics[]): SyncWriteDiagnostics {
  return summarizeSyncWriteRows(diagnostics.flatMap((diagnostic) => diagnostic.rows));
}

/** A sync run's stats from its write diagnostics, as the run ledger stores them. */
export function syncWriteStats(diagnostics: SyncWriteDiagnostics): Record<string, number> {
  return {
    writeRows: diagnostics.summary.total,
    writeUnchanged: diagnostics.summary.unchanged,
    writeCreated: diagnostics.summary.created,
    writeUpdated: diagnostics.summary.updated,
    writeDeleted: diagnostics.summary.deleted,
  };
}

/** The rows a sync wrote (#1861): created, updated (withdrawn included) and deleted. Every sync writer reports its rows (#3283). */
export function syncChangedRows(diagnostics: SyncWriteDiagnostics): number {
  const { created, updated, deleted } = diagnostics.summary;
  return created + updated + deleted;
}

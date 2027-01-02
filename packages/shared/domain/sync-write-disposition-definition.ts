import type { SyncWriteDisposition } from '@poolmaster/contract';

/**
 * What a sync's change row did with the provider's row: one object per `SyncWriteDisposition`,
 * holding every fact that is true of the disposition itself (#4494;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*).
 *
 * How code gets one: the sync run ledger asks `SyncWriteDispositionDefinitionReader`.
 */
export interface SyncWriteDispositionDefinition {
  /** Which disposition this is. The key a run's change rows hold; never the definition. */
  readonly code: SyncWriteDisposition;
  /** What the sync did with the row, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /**
   * Whether the row counts as one the sync failed to do: the run then ends Completed with item
   * errors, or Failed when it used no row at all (`endOfItems`). A row left out on purpose (nothing
   * of ours holds it, an override stands, its year is closed) is an outcome, never a failure.
   */
  readonly isFailedRow: boolean;
}

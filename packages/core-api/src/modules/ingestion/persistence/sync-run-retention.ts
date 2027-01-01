/**
 * Sync-run retention (#1174): every sync run keeps its summary (request, outcome, stats) for a
 * year, and its detailed diagnostics (the changed rows, the job record, the raw provider payload)
 * for SYNC_RUN_DETAILS_KEPT_DAYS. The nightly cleanup runs both steps.
 */

import type { ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { deleteInBatches, type NightlyCleanupStep } from '../../../core/nightly-cleanup';
import { addCalendarMonths } from '../../../core/calendar';

/** How long a sync run's diagnostics are kept, and a provider document's history with them (#3372). */
export const SYNC_RUN_DETAILS_KEPT_DAYS = 30;
const SYNC_RUNS_KEPT_MONTHS = 12;
export const DAY_MS = 24 * 60 * 60_000;

/** The nightly step that deletes a sync run's detailed diagnostics past their retention. */
export class SyncRunDetailsRetention implements NightlyCleanupStep {
  readonly name = 'syncRunDetails';

  constructor(
    private readonly syncRuns: Pick<ProviderSyncRunRepository, 'clearDetailsBatchSubmittedBefore'>,
    private readonly batchSize: number,
  ) {}

  /**
   * Clears the detailed diagnostics of runs submitted more than SYNC_RUN_DETAILS_KEPT_DAYS before
   * `now`, for the nightly cleanup; the runs stay. Answers how many it cleared.
   */
  purge(now: Date): Promise<number> {
    const before = new Date(now.getTime() - SYNC_RUN_DETAILS_KEPT_DAYS * DAY_MS);
    return deleteInBatches((limit) => this.syncRuns.clearDetailsBatchSubmittedBefore(before, limit), this.batchSize);
  }
}

/** The nightly step that deletes sync run summaries past their retention. */
export class SyncRunRetention implements NightlyCleanupStep {
  readonly name = 'syncRuns';

  constructor(
    private readonly syncRuns: Pick<ProviderSyncRunRepository, 'deleteBatchSubmittedBefore'>,
    private readonly batchSize: number,
  ) {}

  /**
   * Deletes the runs submitted more than SYNC_RUNS_KEPT_MONTHS before `now`, for the nightly
   * cleanup; answers how many.
   */
  purge(now: Date): Promise<number> {
    // Held at the month's end, never rolled into the next month (Mar 31 less a month is Feb 28).
    const before = addCalendarMonths(now, -SYNC_RUNS_KEPT_MONTHS);
    return deleteInBatches((limit) => this.syncRuns.deleteBatchSubmittedBefore(before, limit), this.batchSize);
  }
}

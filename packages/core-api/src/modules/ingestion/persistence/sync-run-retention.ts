/**
 * Sync-run retention (#1174): every sync run keeps its summary (request, outcome, stats) and, for a
 * shorter time, its detailed diagnostics (the changed rows, the job record, the raw provider
 * payload). The system config's `kept` group says how long. The nightly cleanup runs both steps.
 */

import type { ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { DAY_MS } from '@poolmaster/shared/domain';
import { deleteInBatches, type NightlyCleanupStep } from '../../../core/nightly-cleanup';
import { addCalendarMonths } from '../../../core/calendar';

/** The nightly step that deletes a sync run's detailed diagnostics past their retention. */
export class SyncRunDetailsRetention implements NightlyCleanupStep {
  readonly name = 'syncRunDetails';

  constructor(
    private readonly syncRuns: Pick<ProviderSyncRunRepository, 'clearDetailsBatchSubmittedBefore'>,
    private readonly keptDays: number,
    private readonly batchSize: number,
  ) {}

  /**
   * Clears the detailed diagnostics of runs submitted more than `keptDays` before
   * `now`, for the nightly cleanup; the runs stay. Answers how many it cleared.
   */
  purge(now: Date): Promise<number> {
    const before = new Date(now.getTime() - this.keptDays * DAY_MS);
    return deleteInBatches((limit) => this.syncRuns.clearDetailsBatchSubmittedBefore(before, limit), this.batchSize);
  }
}

/** The nightly step that deletes sync run summaries past their retention. */
export class SyncRunRetention implements NightlyCleanupStep {
  readonly name = 'syncRuns';

  constructor(
    private readonly syncRuns: Pick<ProviderSyncRunRepository, 'deleteBatchSubmittedBefore'>,
    private readonly keptMonths: number,
    private readonly batchSize: number,
  ) {}

  /**
   * Deletes the runs submitted more than `keptMonths` before `now`, for the nightly
   * cleanup; answers how many.
   */
  purge(now: Date): Promise<number> {
    // Held at the month's end, never rolled into the next month (Mar 31 less a month is Feb 28).
    const before = addCalendarMonths(now, -this.keptMonths);
    return deleteInBatches((limit) => this.syncRuns.deleteBatchSubmittedBefore(before, limit), this.batchSize);
  }
}

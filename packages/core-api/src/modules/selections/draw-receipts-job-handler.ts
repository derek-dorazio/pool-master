/**
 * The SWEEPSTAKES_DRAW_RECEIPTS job's handler (#2853), apart from its payload so the job registry's
 * schemas need not import the service.
 */

import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { SweepstakesDrawReceiptsJobPayload } from './draw-receipts-job';
import type { SelectionService } from './service';

/**
 * Sends one draw's receipts. One that throws is run again like any job, and once its tries are
 * spent it is a Findings row with Retry; a contest deleted since the draw leaves no row.
 */
export function sweepstakesDrawReceiptsJobHandler(selections: Pick<SelectionService, 'sendDrawReceipts'>) {
  return async (drawn: SweepstakesDrawReceiptsJobPayload): Promise<BackgroundJobAnswer> => {
    const outcome = await selections.sendDrawReceipts(drawn);
    return outcome === 'contestGone' ? DISCARD_BACKGROUND_JOB : { changedCount: 1 };
  };
}

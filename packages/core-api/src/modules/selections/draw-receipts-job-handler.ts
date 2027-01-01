/**
 * The SWEEPSTAKES_DRAW_RECEIPTS job's handler (#2853), apart from its payload so the job registry's
 * schemas need not import the service.
 */

import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { SweepstakesDrawReceiptsJobPayload } from './draw-receipts-job';
import type { SelectionService } from './service';

/**
 * Sends one draw's receipts. One that throws is run again like any job, and once its tries are
 * spent it is a Findings row with Retry. One with nothing left to send, its contest deleted or its
 * event gone from the contest since the draw, leaves no row: no retry could send it.
 */
export function sweepstakesDrawReceiptsJobHandler(selections: Pick<SelectionService, 'sendDrawReceipts'>) {
  return async (drawn: SweepstakesDrawReceiptsJobPayload): Promise<BackgroundJobAnswer> => {
    const outcome = await selections.sendDrawReceipts(drawn);
    return outcome === 'sent' ? { changedCount: 1 } : DISCARD_BACKGROUND_JOB;
  };
}

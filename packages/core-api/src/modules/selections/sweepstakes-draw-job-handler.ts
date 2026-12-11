/**
 * The DRAW_SWEEPSTAKES job's handler (#2700), apart from its payload so the job registry's schemas
 * need not import the runner.
 */

import type { FastifyBaseLogger } from 'fastify';
import { JobErrorType, ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { DrawSweepstakesJobPayload } from './sweepstakes-draw-job';
import type { SelectionService, SweepstakesAutoDrawOutcome } from './service';

/**
 * The job's handler. A draw changed the one contest, and resolves its event's SWEEPSTAKES_CANNOT_DRAW
 * an earlier sweep raised when the field was short (if another Sweepstakes on the event still
 * cannot be dealt, its own job raises it again on the next sweep). One drawn already, closed, not yet due or with
 * no entry leaves no row: nothing happened. One the field cannot deal raises a
 * SWEEPSTAKES_CANNOT_DRAW error for its event and keeps its row, since its entries were dealt
 * nothing; the sweep queues a fresh job each minute it stays due (for the five minutes after its
 * lock, AUTO_DRAW_WINDOW_MS), in case the field fills in, so the contest can leave a few such rows. A
 * draw that throws fails its job for good, with no runner retry: the sweep is the retry,
 * queueing a fresh job a minute later while the contest is still due.
 */
export function drawSweepstakesJobHandler(
  selections: Pick<SelectionService, 'drawWhenDue'>,
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>,
  logger?: FastifyBaseLogger,
) {
  return async ({ contestId }: DrawSweepstakesJobPayload): Promise<BackgroundJobAnswer> => {
    let drawn: SweepstakesAutoDrawOutcome;
    try {
      drawn = await selections.drawWhenDue(contestId);
    } catch (error) {
      throw new PermanentBackgroundJobError('The Sweepstakes draw failed', { cause: error });
    }
    switch (drawn.outcome) {
      case 'drawn':
        await findings.resolveOfEvent({ kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW, sportLeagueId: drawn.sportEvent.sportLeagueId, sportEventId: drawn.sportEvent.id });
        return { changedCount: 1, result: { outcome: drawn.outcome } };
      case 'alreadyDrawn':
      case 'closed':
      case 'notDue':
      case 'noEntries':
        return DISCARD_BACKGROUND_JOB;
      case 'fieldTooSmall': {
        const { sportEvent, fieldSize, entryCount, picksPerEntry } = drawn;
        logger?.warn(
          { action: 'sweepstakes.autoDraw.fieldTooSmall', data: { contestId, sportEventId: sportEvent.id, fieldSize, entryCount, picksPerEntry } },
          'A Sweepstakes reached its automatic draw with a field too small to deal its entries',
        );
        await findings.raise([{
          kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW,
          severity: ProviderSyncFindingSeverity.ERROR,
          sportLeagueId: sportEvent.sportLeagueId,
          sportEventId: sportEvent.id,
          providerId: null,
          providerValue: null,
          providerValueName: null,
        }]);
        return { changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome: drawn.outcome, contestId, fieldSize, entryCount, picksPerEntry } };
      }
    }
  };
}

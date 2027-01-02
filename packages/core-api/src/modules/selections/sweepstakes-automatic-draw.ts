/** A Sweepstakes' automatic draw (#2700), as the DRAW_CONTEST job runs it (`AutomaticDraws`). */

import type { FastifyBaseLogger } from 'fastify';
import { JobErrorType, ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../background-jobs/background-job-outcome';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { AutomaticDraw } from './automatic-draws';
import type { SelectionService } from './service';

/**
 * A draw changed the one contest, and resolves its event's SWEEPSTAKES_CANNOT_DRAW an earlier
 * sweep raised when the field was short (if another Sweepstakes on the event still cannot be dealt,
 * its own job raises it again on the next sweep). One drawn already, closed, not yet due or with no
 * entry leaves no row: nothing happened. One the field cannot deal raises a SWEEPSTAKES_CANNOT_DRAW
 * error for its event and keeps its row, since its entries were dealt nothing; the sweep queues a
 * fresh job each minute it stays due, until the field fills in and it deals (#3107), so the contest
 * leaves one such row a minute meanwhile.
 */
export function sweepstakesAutomaticDraw(
  selections: Pick<SelectionService, 'drawWhenDue'>,
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>,
  logger?: FastifyBaseLogger,
): AutomaticDraw {
  return async (contestId) => {
    const drawn = await selections.drawWhenDue(contestId);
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

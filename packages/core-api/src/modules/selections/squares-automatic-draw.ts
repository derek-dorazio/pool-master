/** A squares board's automatic draw (#1760), as the DRAW_CONTEST job runs it (`AutomaticDraws`). */

import type { FastifyBaseLogger } from 'fastify';
import { JobErrorType } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../background-jobs/background-job-outcome';
import type { AutomaticDraw } from './automatic-draws';
import type { SquaresService } from './squares-service';

/**
 * A draw changed the one board. A board drawn already, or no longer due, leaves no row (#1865):
 * nothing happened. A board whose draw closed undrawn (its first quarter scored first, which the
 * due read leaves out, so only a race within the job reaches it) keeps its row, held back, and is logged,
 * since it never got its numbers.
 */
export function squaresAutomaticDraw(squares: Pick<SquaresService, 'drawWhenDue'>, logger?: FastifyBaseLogger): AutomaticDraw {
  return async (contestId) => {
    const outcome = await squares.drawWhenDue(contestId);
    switch (outcome) {
      case 'drawn':
        return { changedCount: 1, result: { outcome } };
      case 'alreadyDrawn':
      case 'notDue':
        return DISCARD_BACKGROUND_JOB;
      case 'closed':
        logger?.warn({ action: 'squares.autoDraw.closed', data: { contestId } }, 'A squares board reached its closed draw with no numbers drawn');
        return { changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome } };
    }
  };
}

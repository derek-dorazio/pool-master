/**
 * The DRAW_SQUARES_BOARD job's handler (#1773), apart from its payload so the job registry's
 * schemas need not import the runner.
 */

import type { FastifyBaseLogger } from 'fastify';
import { JobErrorType } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { DrawSquaresBoardJobPayload } from './squares-draw-job';
import type { SquaresAutoDrawOutcome, SquaresService } from './squares-service';

/**
 * The job's handler. A draw changed the one board. A board drawn already, or no longer due,
 * leaves no row (#1865): nothing happened. A board whose draw closed undrawn (its first quarter
 * scored first, which the sweep's read leaves out, so only a race reaches it) keeps its row, held
 * back, and is logged, since it never got its numbers. A draw that throws fails its job for good,
 * with no runner retry: the sweep is the retry, queueing a fresh job for a board still due a minute
 * later, so a board that keeps failing is tried once a minute and leaves one FAILED row each time.
 */
export function drawSquaresBoardJobHandler(squares: Pick<SquaresService, 'drawWhenDue'>, logger?: FastifyBaseLogger) {
  return async ({ contestId }: DrawSquaresBoardJobPayload): Promise<BackgroundJobAnswer> => {
    let outcome: SquaresAutoDrawOutcome;
    try {
      outcome = await squares.drawWhenDue(contestId);
    } catch (error) {
      throw new PermanentBackgroundJobError('The squares draw failed', { cause: error });
    }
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

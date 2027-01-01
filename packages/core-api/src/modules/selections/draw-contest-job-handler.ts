/**
 * The DRAW_CONTEST job's handler (#4560), apart from its payload so the job registry's schemas need
 * not import the runner.
 */

import type { ContestRepository } from '@poolmaster/shared/db';
import { hasAutomaticDraw } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { AutomaticDraws } from './automatic-draws';
import type { DrawContestJobPayload } from './draw-contest-job';

/**
 * The job's handler: it asks whether the contest is still due its draw, by the sweep's own rule, and
 * runs its type's draw. One drawn, closed, moved later or deleted since the sweep leaves no row. A
 * draw that throws fails its job for good, with no runner retry: the sweep is the retry, queueing a
 * fresh job a minute later while the contest is still due, so one that keeps failing is tried once a
 * minute and leaves one FAILED row each time.
 */
export function drawContestJobHandler(contests: Pick<ContestRepository, 'findDueForDrawById'>, draws: AutomaticDraws, now: Clock) {
  return async ({ contestId }: DrawContestJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      const definition = (await contests.findDueForDrawById(contestId, now()))?.typeDefinition;
      if (definition === undefined || !hasAutomaticDraw(definition)) return DISCARD_BACKGROUND_JOB;
      return await draws[definition.code](contestId);
    } catch (error) {
      throw new PermanentBackgroundJobError('The draw failed', { cause: error });
    }
  };
}

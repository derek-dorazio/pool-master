/**
 * The LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job's handler (#2852), apart from its payload so the job
 * registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { PlanPreviewEndingJobPayload } from './plan-preview-ending-job';
import type { PlanPreviewNotices } from './plan-preview-notices';

/**
 * The job's handler, reminding the league at the time the job runs. A reminder that throws fails
 * its job for good, with no runner retry: the sweep is the retry, queueing a fresh job every five
 * minutes while the league is still due and untold, so a league that keeps failing leaves one
 * FAILED row each sweep rather than a growing chain of retries.
 */
export function planPreviewEndingJobHandler(notices: Pick<PlanPreviewNotices, 'remindLeague'>, now: () => Date) {
  return async ({ leagueId }: PlanPreviewEndingJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await notices.remindLeague(leagueId, now());
    } catch (error) {
      throw new PermanentBackgroundJobError('The Premium preview ending reminder failed', { cause: error });
    }
  };
}

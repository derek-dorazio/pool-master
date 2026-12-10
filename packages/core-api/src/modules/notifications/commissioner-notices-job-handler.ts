/**
 * The LEAGUE_COMMISSIONER_NOTICES job's handler (#2850), apart from its payload so the job
 * registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { CommissionerNotices } from './commissioner-notices';
import type { CommissionerNoticesJobPayload } from './commissioner-notices-job';

/**
 * The job's handler, at the time the job runs. A notice that throws fails its job for good, with
 * no runner retry: the sweep is the retry, queueing a fresh job every five minutes while the league
 * is still due, so a league that keeps failing leaves one FAILED row each sweep rather than a
 * growing chain of retries.
 */
export function commissionerNoticesJobHandler(notices: Pick<CommissionerNotices, 'noticeLeague'>, now: () => Date) {
  return async ({ leagueId }: CommissionerNoticesJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await notices.noticeLeague(leagueId, now());
    } catch (error) {
      throw new PermanentBackgroundJobError('The commissioner notices failed', { cause: error });
    }
  };
}

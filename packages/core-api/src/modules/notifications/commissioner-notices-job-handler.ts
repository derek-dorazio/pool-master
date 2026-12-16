/**
 * The LEAGUE_COMMISSIONER_NOTICES and LEAGUE_COMMISSIONER_NOTICE jobs' handlers (#2850, #3069),
 * apart from their payloads so the job registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { CommissionerNotices } from './commissioner-notices';
import type { CommissionerNoticeJobPayload, CommissionerNoticesJobPayload } from './commissioner-notices-job';

/**
 * The league's job's handler, at the time the job runs: it reads what is due and queues a job per
 * notice. A read that throws fails its job for good, with no runner retry: the sweep is the retry,
 * queueing a fresh job every five minutes while the league is still due, so a league that keeps
 * failing leaves one FAILED row each sweep rather than a growing chain of retries.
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

/**
 * One notice's handler (#3069). A notice that throws fails its own job for good, as the league's
 * does: the sweep's next league job queues it again while it is still due, and the league's other
 * notices went in jobs of their own.
 */
export function commissionerNoticeJobHandler(notices: Pick<CommissionerNotices, 'sendNotice'>, now: () => Date) {
  return async (notice: CommissionerNoticeJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await notices.sendNotice(notice, now());
    } catch (error) {
      throw new PermanentBackgroundJobError('The commissioner notice failed', { cause: error });
    }
  };
}

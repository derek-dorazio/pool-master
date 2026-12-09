/**
 * The LEAGUE_MEMBER_JOINED_EMAILS job's handler (#2851), apart from its payload so the job
 * registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { MemberJoinedNextDayJobPayload } from './member-joined-job';
import type { MemberJoinedNotices } from './member-joined-notices';

/**
 * The job's handler. An email that throws fails its job for good, with no runner retry: the sweep
 * is the retry, queueing a fresh job every five minutes while the league's day is still untold, so
 * a league that keeps failing leaves one FAILED row each sweep rather than a growing chain of
 * retries.
 */
export function memberJoinedNextDayJobHandler(notices: Pick<MemberJoinedNotices, 'tellNextDay'>) {
  return async ({ leagueId, day }: MemberJoinedNextDayJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await notices.tellNextDay(leagueId, day);
    } catch (error) {
      throw new PermanentBackgroundJobError('The next day new member email failed', { cause: error });
    }
  };
}

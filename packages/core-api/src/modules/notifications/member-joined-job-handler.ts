/**
 * The LEAGUE_MEMBER_JOINED_EMAILS (#2851) and LEAGUE_MEMBER_JOINED_EMAIL (#3446) jobs' handlers,
 * apart from their payloads so the job registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { MemberJoinedAtOnceJobPayload, MemberJoinedNextDayJobPayload } from './member-joined-job';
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

/**
 * The at-once job's handler. A failed email fails the job and the runner tries it again, as any
 * job's retry: nothing else would, since no sweep looks for joins told at once.
 */
export function memberJoinedAtOnceJobHandler(notices: Pick<MemberJoinedNotices, 'tellJoined'>) {
  return ({ leagueId, userId }: MemberJoinedAtOnceJobPayload): Promise<BackgroundJobAnswer> => notices.tellJoined(leagueId, userId);
}

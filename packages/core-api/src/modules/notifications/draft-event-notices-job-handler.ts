/**
 * The SPORT_EVENT_STILL_DRAFT_EMAILS job's handler (#2917), apart from its payload so the job
 * registry's schemas need not import the runner.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';
import type { SportEventStillDraftEmailsJobPayload } from './draft-event-notices-job';
import type { DraftEventNotices } from './draft-event-notices';

/**
 * The job's handler, warning about the draft at the time the job runs. Anything that throws, the
 * event's read as much as the emails, fails the job for good, with no runner retry: the sweep is
 * the retry, queueing a fresh job every five minutes while the draft is still due its warning.
 */
export function sportEventStillDraftEmailsJobHandler(notices: Pick<DraftEventNotices, 'noticeEvent'>, now: () => Date) {
  return async ({ sportEventId }: SportEventStillDraftEmailsJobPayload): Promise<BackgroundJobAnswer> => {
    try {
      return await notices.noticeEvent(sportEventId, now());
    } catch (error) {
      throw new PermanentBackgroundJobError('The event still in draft email failed', { cause: error });
    }
  };
}

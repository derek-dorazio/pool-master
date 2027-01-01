import { BackgroundJobType, JobStartedAs, type BackgroundJobRequest, type JobStart } from '@poolmaster/shared/domain';

/**
 * The event pages' clear (#3884), as a change the pages show carries it: one waiting for every
 * page, whatever the change, so its payload names only its first round and its dedupe key is the job's type.
 */
export function eventPagesClearJob(start: JobStart): BackgroundJobRequest {
  return { type: BackgroundJobType.CLEAR_EVENT_PAGES, payload: { round: 'FIRST' }, dedupeKey: BackgroundJobType.CLEAR_EVENT_PAGES, start, startedAs: JobStartedAs.FOLLOW_UP };
}

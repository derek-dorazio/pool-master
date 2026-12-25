import { BackgroundJobType, type BackgroundJobRequest, type JobStart } from '@poolmaster/shared/domain';

/**
 * The event pages' clear (#3884), as a change the pages show carries it: one waiting for every
 * page, whatever the change, so its payload is empty and its dedupe key is the job's type.
 */
export function eventPagesClearJob(start: JobStart): BackgroundJobRequest {
  return { type: BackgroundJobType.CLEAR_EVENT_PAGES, payload: {}, dedupeKey: BackgroundJobType.CLEAR_EVENT_PAGES, start };
}

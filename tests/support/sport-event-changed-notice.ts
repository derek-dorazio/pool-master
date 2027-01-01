import { JobStartedAs, BackgroundJobType, JobTrigger, NO_CONTEST_REACH, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { SportEventChangedNotice } from '../../packages/core-api/src/modules/notifications';
import { mockFn } from './mock-fn';

/** The job the recording notice below answers for one event change: recognisable, not real. */
export function eventChangedJob(sportEventId: string, kind: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS,
    payload: { sportEventId, kind },
    dedupeKey: `CONTEST_EVENT_CHANGED_EMAILS:${sportEventId}:${kind}`,
    start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP,
  };
}

/** An event-changed notice that answers one `eventChangedJob` per change it is asked about, one per slot whose tiebreaker game was replaced, one per moved lock event, and no reach for a root admin's lock move. */
export function recordingSportEventChangedNotice() {
  return {
    sportEventChangedJobs: mockFn<SportEventChangedNotice['sportEventChangedJobs']>(async (sportEventId, change) => [eventChangedJob(sportEventId, change.kind)]),
    tiebreakerGamesChangedJobs: mockFn<SportEventChangedNotice['tiebreakerGamesChangedJobs']>(async (sportEventId, slots) => slots.map((slot) => eventChangedJob(sportEventId, `tiebreaker-${slot.seasonSlotId}`))),
    lockMovedJobs: mockFn<SportEventChangedNotice['lockMovedJobs']>(async (moved) => [eventChangedJob(moved.sportEventId, 'lock-moved')]),
    lockMovedReach: mockFn<SportEventChangedNotice['lockMovedReach']>(async () => NO_CONTEST_REACH),
  };
}

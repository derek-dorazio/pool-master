import { BackgroundJobType, JobStartedAs, type BackgroundJobRequest, type JobStart } from '@poolmaster/shared/domain';

/** The live standings job a write of an event's results, or a decided game, carries (#2849), for one event. */
export function eventLiveStandingsJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
    payload: { sportEventId },
    sportEventId,
    dedupeKey: `${BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS}:${sportEventId}`,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
  };
}

/**
 * One live contest's standings check (#2849), as a contest write carries it: a job a test hands a
 * write so it can see the job land with the write, or the write fail with it. Its dedupe key holds
 * one waiting per contest, like the real one does per contest and minute.
 */
export function contestLiveStandingsJob(contestId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.CONTEST_LIVE_STANDINGS,
    payload: { contestId },
    dedupeKey: `${BackgroundJobType.CONTEST_LIVE_STANDINGS}:${contestId}`,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
  };
}

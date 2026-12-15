import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { TEST_JOB_START } from './in-memory-background-jobs';

/** The job voiding the picks on the event's games postponed or moved away (#2016), as a write carries it. */
export function voidUnplayedGamePicksJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.VOID_UNPLAYED_GAME_PICKS}:${sportEventId}`,
  };
}

/** The job a write of an event's games, or a decided game, carries to look again at its contests' entry reminders (18.C). */
export function remindersRecheckJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.RECHECK_EVENT_REMINDERS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.RECHECK_EVENT_REMINDERS}:${sportEventId}`,
  };
}

/** The job a decided game or a scored period carries to take its event's contests past their cutoff live (#2914). */
export function eventContestsActivationJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.ACTIVATE_EVENT_CONTESTS}:${sportEventId}`,
  };
}

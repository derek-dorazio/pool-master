import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { TEST_JOB_START } from './in-memory-background-jobs';

/** The job a write of an event's games, or a decided game, carries to run its slots' tiebreaker rule again (#2048). */
export function slotTiebreakersRefreshJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SLOT_TIEBREAKERS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.REFRESH_SLOT_TIEBREAKERS}:${sportEventId}`,
  };
}

/** The job a write that moves a Match's status carries to refresh its event's Season slot statuses (#2013). */
export function slotStatusRefreshJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SLOT_STATUS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.REFRESH_SLOT_STATUS}:${sportEventId}`,
  };
}

/**
 * The job a write that moves a Match's status carries to refresh the Season competitions whose
 * FINAL slot the event plays, so the champion follows a corrected final (#2158).
 */
export function finalChampionRefreshJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS,
    payload: { of: 'EVENT_FINALS', sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS}:EVENT_FINALS:${sportEventId}`,
  };
}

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

/** The job a write of an event's games carries to date its Season slots from their Games (#2689). */
export function slotDatesRefreshJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SEASON_SLOT_DATES,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_SLOT_DATES}:${sportEventId}`,
  };
}

/** The job a write of an event's games carries to work out its slots' and Games' lock times again (#3077). */
export function eventLocksRefreshJob(sportEventId: string): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_EVENT_LOCKS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start: TEST_JOB_START,
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${sportEventId}`,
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

import { JobStartedAs, BackgroundJobSubjectKind, BackgroundJobType, type BackgroundJobRequest, type JobStart } from '@poolmaster/shared/domain';

/** The job a bracket write carries to run its slots' tiebreaker rule again (#2048). */
export function slotTiebreakersRefreshJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SLOT_TIEBREAKERS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.REFRESH_SLOT_TIEBREAKERS}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

/** The job voiding the picks on the event's games postponed or moved away (#2016), as a write carries it. */
export function voidUnplayedGamePicksJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.VOID_UNPLAYED_GAME_PICKS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.VOID_UNPLAYED_GAME_PICKS}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

/** The job a write of an event's games, or a decided game, carries to look again at its contests' entry reminders (18.C). */
export function remindersRecheckJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.RECHECK_REMINDERS,
    payload: { of: 'EVENT', sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.RECHECK_REMINDERS}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

/** The job a bracket write carries to date its Season slots from their Games (#2689). */
export function slotDatesRefreshJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_SEASON_SLOT_DATES,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_SLOT_DATES}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

/** The job a bracket write carries to work out its slots' and Games' lock times again (#3077). */
export function eventLocksRefreshJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REFRESH_EVENT_LOCKS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

/** The job a decided game or a scored period carries to take its event's contests past their cutoff live (#2914). */
export function eventContestsActivationJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
    payload: { sportEventId },
    sportEventId,
    runAt: undefined,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    dedupeKey: `${BackgroundJobType.ACTIVATE_EVENT_CONTESTS}:${sportEventId}`,
    subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: sportEventId },
  };
}

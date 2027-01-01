import { BackgroundJobFinalFailure, BackgroundJobKind, type BackgroundJobSubjectKind, BackgroundJobStatus, BackgroundJobType, JobTrigger, ProviderSyncFindingSeverity, type JobErrorType } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * One background job (#1439): durable work a request handed off, run by whichever server task
 * claims it. Its payload is checked against its type's schema when it is queued and again when
 * it runs.
 */
export interface BackgroundJob {
  id: string;
  type: BackgroundJobType;
  /** The job's input, as stored: JSON its type's schema reads. */
  payload: unknown;
  status: BackgroundJobStatus;
  /** When it is due: first queued, or retried after a failed try. */
  runAt: Date;
  /** Tries so far, counting the one in progress. */
  attempts: number;
  /** While RUNNING, until when the claiming task holds it; past this it is due again. */
  leaseUntil?: Date;
  /** The error of the last failed try. */
  lastError?: string;
  /**
   * The job's scope (#1819), from its payload: the sport league of a job on a whole league, the
   * event of a job on one event. A job on an event names no league; its league is its event's.
   */
  sportLeagueId?: string;
  sportEventId?: string;
  /** What a SUCCEEDED job's handler reported it did (#1819). */
  result?: BackgroundJobResult;
  /** What started it (#1861). */
  trigger: JobTrigger;
  /** The person whose request queued it: set only for ADMIN and COMMISSIONER, while their account exists. */
  startedBy?: BackgroundJobStarter;
  /** When its latest try started (#1861); unset until it is first claimed. */
  startedAt?: Date;
  /**
   * How many rows a SUCCEEDED job created or changed (#1861): events, field participants,
   * contests settled, emails queued. Unset until it succeeds.
   */
  changedCount?: number;
  /**
   * Why it did not do its work (#1861): set with `lastError` on a failed try, and on a job that
   * finished but was held back, such as a release whose checks failed.
   */
  errorType?: JobErrorType;
  createdAt: Date;
  /** When it SUCCEEDED or FAILED. */
  completedAt?: Date;
  /**
   * What its work is about (#3309), from its typed payload through its type's definition
   * (`BACKGROUND_JOB_SUBJECTS`): a newer success of the same type and subject replaces its failure.
   * Unset for a type that names none.
   */
  subject?: BackgroundJobSubject;
  /** When a root admin CLOSED it (#3309). */
  closedAt?: Date;
}

/** Who started a job from a request (#1861), named as screens name a person. */
export interface BackgroundJobStarter {
  id: string;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
}

/**
 * What started a job (#1861): every job queued records one. ADMIN and COMMISSIONER name the
 * signed-in person whose request queued it; the others name no one.
 */
export type JobStart =
  | { trigger: Exclude<JobTrigger, PersonJobTrigger> }
  | { trigger: PersonJobTrigger; startedByUserId: string };

/**
 * What a job's handler reports (#1861): how many rows it created or changed, a reason it was
 * held back when it finished without doing its work, and anything else to keep as its result.
 */
export interface BackgroundJobOutcome {
  changedCount: number;
  heldBack?: JobErrorType;
  result?: BackgroundJobResult;
}

/** What a job's handler may report it did, kept on the job and shown on Activity (#1819). JSON. */
export type BackgroundJobResult = Record<string, unknown>;

/** The sport league or event a job is about (#1819); a job about neither has neither. */
export interface BackgroundJobScope {
  sportLeagueId?: string;
  sportEventId?: string;
}

/**
 * A job to queue, its payload already checked against its type's schema. A `dedupeKey` a job
 * waiting for its first try holds queues nothing: one such job per subject. The key is released
 * for good when the job is claimed, so a request made while it runs, or while it waits to be
 * retried, queues a fresh one.
 */
export interface BackgroundJobRequest extends BackgroundJobScope {
  type: BackgroundJobType;
  payload: unknown;
  /** Due at once when omitted. */
  runAt?: Date;
  dedupeKey?: string;
  /** What started it (#1861). */
  start: JobStart;
  /** What its work is about (#3309), set by the queue from the payload; none for a type that names none. */
  subject?: BackgroundJobSubject;
}

/** What a job's work is about (#3309): a typed reference to one thing, never a string built from it. */
export interface BackgroundJobSubject {
  kind: BackgroundJobSubjectKind;
  id: string;
}

/**
 * Each job type's Activity kind (#1819). Exhaustive over the type, so a new type without a kind
 * fails typecheck.
 */
export const BACKGROUND_JOB_KINDS = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: BackgroundJobKind.SYNC,
  [BackgroundJobType.SYNC_EVENT_SCORES]: BackgroundJobKind.SYNC,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: BackgroundJobKind.SYNC,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: BackgroundJobKind.SYNC,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: BackgroundJobKind.SYNC,
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.SETTLE_CONTEST]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.RESETTLE_CONTEST]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: BackgroundJobKind.SETTLEMENT,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: BackgroundJobKind.RELEASE,
  [BackgroundJobType.VALUE_SYNCED_FIELD]: BackgroundJobKind.SYNC,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: BackgroundJobKind.STATUS,
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: BackgroundJobKind.SYNC,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: BackgroundJobKind.STATUS,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: BackgroundJobKind.STATUS,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: BackgroundJobKind.STATUS,
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: BackgroundJobKind.CHAMPIONSHIP,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: BackgroundJobKind.PICKS,
  [BackgroundJobType.SCORE_GAME_PLAYERS]: BackgroundJobKind.PLAYERS,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: BackgroundJobKind.PLAYERS,
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: BackgroundJobKind.SYNC,
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: BackgroundJobKind.PLAYERS,
  [BackgroundJobType.CROWN_DUE_CUPS]: BackgroundJobKind.CHAMPIONSHIP,
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: BackgroundJobKind.CHAMPIONSHIP,
  [BackgroundJobType.REMAP_PROVIDER]: BackgroundJobKind.SYNC,
  [BackgroundJobType.DRAW_SQUARES_BOARD]: BackgroundJobKind.DRAW,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: BackgroundJobKind.DRAW,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: BackgroundJobKind.SYNC,
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: BackgroundJobKind.PICKS,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: BackgroundJobKind.CHAMPIONSHIP,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: BackgroundJobKind.EMAIL,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: BackgroundJobKind.STATUS,
  // What the public event pages show was worked out again: their kept copies at the CDN go (#3884).
  [BackgroundJobType.CLEAR_EVENT_PAGES]: BackgroundJobKind.STATUS,
  // A participant's shown name moved: the events showing them get a new schedule version (#3910).
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: BackgroundJobKind.STATUS,
} as const satisfies Record<BackgroundJobType, BackgroundJobKind>;

/**
 * Whether a job of this type records its tries as provider sync runs (#1828), each run naming the
 * job. A job given up after its leases kept lapsing never ran its handler to the end, so the runner
 * fails the runs such a job left IN_PROGRESS. Exhaustive over the type, so a new type must say
 * whether it records runs.
 */
export const BACKGROUND_JOB_RECORDS_SYNC_RUNS = {
  [BackgroundJobType.SYNC_EVENT_FIELD]: true,
  [BackgroundJobType.SYNC_EVENT_SCORES]: true,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: true,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: true,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: true,
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: false,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: false,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: false,
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: false,
  [BackgroundJobType.SETTLE_CONTEST]: false,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: false,
  [BackgroundJobType.RESETTLE_CONTEST]: false,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: false,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: false,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: false,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: false,
  [BackgroundJobType.RELEASE_SPORT_EVENT]: false,
  [BackgroundJobType.VALUE_SYNCED_FIELD]: false,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: false,
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: false,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: false,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: false,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: false,
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: false,
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: false,
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: false,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: false,
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: false,
  [BackgroundJobType.SCORE_GAME_PLAYERS]: false,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: false,
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: false,
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: false,
  [BackgroundJobType.CROWN_DUE_CUPS]: false,
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: false,
  [BackgroundJobType.REMAP_PROVIDER]: false,
  [BackgroundJobType.DRAW_SQUARES_BOARD]: false,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: false,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: false,
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: false,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: false,
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: false,
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: false,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: false,
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: false,
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: false,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: false,
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: false,
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: false,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: false,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: false,
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: false,
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: false,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: false,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: false,
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: false,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: false,
  [BackgroundJobType.CLEAR_EVENT_PAGES]: false,
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: false,
} as const satisfies Record<BackgroundJobType, boolean>;

/**
 * What each job type's failure for good means (#3309): NEEDS_ADMIN when no later scheduled run does
 * its work, so it shows on Findings until it is run again or closed (or, for a type whose definition
 * names a subject in `BACKGROUND_JOB_SUBJECTS`, until a newer job of the same subject succeeds);
 * NEXT_RUN_REPLACES when a named later run does the same work. Exhaustive over the type, so a new
 * type does not compile until it says which. Findings takes its job types from here alone.
 */
export const BACKGROUND_JOB_FINAL_FAILURE = {
  // The sync tick syncs the field again, and a failed sync is its own SYNC_FAILED finding.
  [BackgroundJobType.SYNC_EVENT_FIELD]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.SYNC_EVENT_SCORES]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.SYNC_LEAGUE_EVENTS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.SYNC_LEAGUE_ROSTER]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.SYNC_EVENT_BOX_SCORES]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // Each email job is queued once, by the change it tells of.
  [BackgroundJobType.CONTEST_STARTED_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CONTEST_SETTLED_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // A settle is queued once, by the slot or game it settles.
  [BackgroundJobType.SETTLE_SLOT_CONTESTS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.SETTLE_CONTEST]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.RESETTLE_SLOT_CONTESTS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.RESETTLE_CONTEST]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.SETTLE_GAME_CONTESTS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.SETTLE_GAME_CONTEST]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // Follow-up work queued once by the write that needs it.
  [BackgroundJobType.RELEASE_SPORT_EVENT]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.VALUE_SYNCED_FIELD]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.ACTIVATE_EVENT_CONTESTS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // No other run resolves an unmapped-participant finding once its participant is mapped: only this job does.
  [BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.REFRESH_SEASON_SLOT_DATES]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.REFRESH_EVENT_LOCKS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.RECHECK_EVENT_REMINDERS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.RECHECK_ALL_REMINDERS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.YEAR_IN_REVIEW_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.SCORE_GAME_PLAYERS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.RATE_LEAGUE_PLAYERS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.BACKFILL_RATING_BOX_SCORES]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.BUILD_PLAYER_TIER_SETS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.CROWN_DUE_CUPS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.REMAP_PROVIDER]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // A sweep queues it again while its work is still owed.
  [BackgroundJobType.DRAW_SQUARES_BOARD]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.DRAW_SWEEPSTAKES]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.CONTEST_ENTRY_REMINDERS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.CHECK_PROVIDER_FINDINGS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // Queued once, by the void or the sync that needs it.
  [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  [BackgroundJobType.TELL_SETTLED_EVENT_START]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // Queued once, by the draw.
  [BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // Queued once, by the commissioner's press.
  [BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // A sweep queues it again while its work is still owed.
  [BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // The five-minute PLAN_PREVIEW_NOTICES sweep reads every league due a reminder and not yet told,
  // so it queues the league again while the reminder is still due.
  [BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // The MEMBER_JOINED_NOTICES sweep queues only yesterday's joins, so once the day has passed no
  // later run covers a day whose email failed for good.
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // The five-minute COMMISSIONER_NOTICES sweep works every league's due notices out again, untold
  // ones included, so it queues the league and its notice again while the notice is due.
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // The next sweep starts its pages again from the first.
  [BackgroundJobType.COMMISSIONER_NOTICES_PAGE]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // Live standings: the next results write tells the newer standings.
  [BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.CONTEST_LIVE_STANDINGS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.CONTEST_STANDINGS_MOMENT]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // The five-minute draft event notices sweep queues every draft due its warning and not told
  // today, so it queues the event again that day, and the next day's warning tells the same draft.
  [BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // A clear that fails for good leaves the pages' copies until they age out, within the hour
  // `PUBLIC_CACHE_CONTROL` gives them, or the next change's clear goes first (#3884).
  [BackgroundJobType.CLEAR_EVENT_PAGES]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  // No later run raises the same events: a job failed for good leaves the boards showing the old
  // name until another of their inputs moves, so a root admin runs it again (#3910).
  [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS]: BackgroundJobFinalFailure.NEEDS_ADMIN,
  // The MEMBER_JOINED_NOTICES sweep's next-day email lists every join of the day not told at once,
  // so a join whose at-once email failed for good is told the next morning.
  [BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
  [BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL]: BackgroundJobFinalFailure.NEXT_RUN_REPLACES,
} as const satisfies Record<BackgroundJobType, BackgroundJobFinalFailure>;

/** The job types whose failure for good needs a root admin (#3309): the ones Findings shows. */
export function backgroundJobTypesNeedingAdmin(): BackgroundJobType[] {
  return (Object.keys(BACKGROUND_JOB_FINAL_FAILURE) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_FINAL_FAILURE[type] === BackgroundJobFinalFailure.NEEDS_ADMIN);
}

/**
 * How serious an open failed job is on Findings (#3309): an ERROR, as the work it was queued for is
 * not done until a root admin acts. It needs action while open, so it counts in Issues.
 */
export const FAILED_JOB_FINDING_SEVERITY = ProviderSyncFindingSeverity.ERROR;

/**
 * The job types that are provider syncs (#3383): those that record their tries as provider sync
 * runs (`BACKGROUND_JOB_RECORDS_SYNC_RUNS`), the one fact both read. A job that reads box scores for
 * ratings gives way while one is due, so the feed's own syncs go first.
 */
export function providerSyncJobTypes(): BackgroundJobType[] {
  return (Object.keys(BACKGROUND_JOB_RECORDS_SYNC_RUNS) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_RECORDS_SYNC_RUNS[type]);
}

/**
 * A job's declared status moves (#3160). A runner claims a QUEUED job, or a RUNNING one whose lease
 * ran out, into RUNNING; a try ends it SUCCEEDED or FAILED, or puts it back QUEUED for a later try;
 * a root admin requeues a FAILED one, or closes it without running it again (#3309). SUCCEEDED and
 * CLOSED are final. Written only in the background job repository adapter.
 */
export const BACKGROUND_JOB_STATUS_MOVES = {
  [BackgroundJobStatus.QUEUED]: [BackgroundJobStatus.RUNNING],
  [BackgroundJobStatus.RUNNING]: [BackgroundJobStatus.RUNNING, BackgroundJobStatus.QUEUED, BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.FAILED],
  [BackgroundJobStatus.SUCCEEDED]: [],
  [BackgroundJobStatus.FAILED]: [BackgroundJobStatus.QUEUED, BackgroundJobStatus.CLOSED],
  [BackgroundJobStatus.CLOSED]: [],
} as const satisfies StatusMoves<BackgroundJobStatus>;

/** The status a job is queued in. */
export const BACKGROUND_JOB_INITIAL_STATUS = BackgroundJobStatus.QUEUED;

/** A declared move of a job's status: into `To`, or any declared move. */
export type BackgroundJobStatusMove<To extends BackgroundJobStatus = BackgroundJobStatus> = To extends BackgroundJobStatus
  ? ([To] extends [AnyStatusMove<typeof BACKGROUND_JOB_STATUS_MOVES>['to']] ? StatusMove<typeof BACKGROUND_JOB_STATUS_MOVES, To> : never)
  : never;

/**
 * A root admin's run of a job again (#2432): from FAILED, which the runner will not try again. Every
 * job type may: the runner already re-runs a failed try up to three times, so each handler is
 * written to be run again with the same payload.
 */
export const REQUEUE_FAILED_JOB: BackgroundJobStatusMove<typeof BackgroundJobStatus.QUEUED> = {
  from: [BackgroundJobStatus.FAILED],
  to: BackgroundJobStatus.QUEUED,
};

/**
 * A root admin's close of a FAILED job without running it again (#3309): its failure is known and
 * needs nothing more, so it leaves Findings. Recorded with who closed it and when.
 */
export const CLOSE_FAILED_JOB: BackgroundJobStatusMove<typeof BackgroundJobStatus.CLOSED> = {
  from: [BackgroundJobStatus.FAILED],
  to: BackgroundJobStatus.CLOSED,
};

/** Whether a root admin may close a job of this status (#3309): one `CLOSE_FAILED_JOB` moves from. */
export function canCloseBackgroundJob(status: BackgroundJobStatus): boolean {
  return (CLOSE_FAILED_JOB.from as readonly BackgroundJobStatus[]).includes(status);
}

/** Whether a root admin may run a job of this status again from Activity: one `REQUEUE_FAILED_JOB` moves from. */
export function canRetryBackgroundJob(status: BackgroundJobStatus): boolean {
  return (REQUEUE_FAILED_JOB.from as readonly BackgroundJobStatus[]).includes(status);
}

/** The job types of one Activity kind. */
function backgroundJobTypesOfKind(kind: BackgroundJobKind): BackgroundJobType[] {
  return (Object.keys(BACKGROUND_JOB_KINDS) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_KINDS[type] === kind);
}

/**
 * What Activity asks for (#1819): every filter narrows, and a creation window bounds the read.
 * Nothing pages it; the grid holds thousands of rows.
 */
export interface BackgroundJobActivityFilter {
  /** A league's own jobs and the jobs on any of its events, whose ids the events' owner answers. */
  sportLeague?: { id: string; sportEventIds: readonly string[] };
  sportEventId?: string;
  createdFrom: Date;
  createdTo: Date;
}

/**
 * The triggers that name a person (#1861): the role the route they acted through requires, not
 * their highest role, so a root admin using a league's commissioner tools is a COMMISSIONER.
 */
export type PersonJobTrigger = typeof JobTrigger.ADMIN | typeof JobTrigger.COMMISSIONER;

/**
 * The jobs a root admin acts on, which Activity opens on (#3297, `ActivityView.ATTENTION`): any
 * job that FAILED, every sync, and every job a person started. Each list widens the read: a job
 * matching any one of them is shown.
 */
export interface BackgroundJobAttention {
  statuses: readonly BackgroundJobStatus[];
  types: readonly BackgroundJobType[];
  triggers: readonly JobTrigger[];
}

/** The one rule for what needs a root admin's eye on Activity (#3297). */
export const ACTIVITY_ATTENTION: BackgroundJobAttention = {
  statuses: [BackgroundJobStatus.FAILED],
  types: backgroundJobTypesOfKind(BackgroundJobKind.SYNC),
  // The triggers that name a person: a root admin's or a commissioner's.
  triggers: [JobTrigger.ADMIN, JobTrigger.COMMISSIONER] satisfies readonly PersonJobTrigger[],
};

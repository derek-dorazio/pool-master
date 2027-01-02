import { BackgroundJobFinalFailure, BackgroundJobKind, BackgroundJobRerunBy, type BackgroundJobStep, type BackgroundJobSubjectKind, BackgroundJobStatus, type BackgroundJobType, JobStartedAs, JobTrigger, ProviderSyncFindingSeverity, type JobErrorType } from '@poolmaster/contract';
import type { BackgroundJobItemsAnswer, ItemCounts } from './background-job-items';
import type { BackgroundJobTypeDefinition } from './background-job-type-definition';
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
  /** What a finished job's handler reported it did (#1819); on a job with item errors, them too (`keptItemErrors` wrote them). */
  result?: BackgroundJobResult;
  /** How many of its items were not done on its latest try (#4476). A figure beside the status, never the deciding fact. */
  itemErrorCount: number;
  /**
   * Which step a job with items is at (#4552): unset for a type with none. The job runner reads it
   * to run the step it claimed; nothing else decides anything from it (`jobDueFor` says what is due).
   */
  step?: BackgroundJobStep;
  /** How many items its list saved (#4552): written once with the list and never changed. Unset until then. */
  itemCount?: number;
  /** What started it (#1861). */
  trigger: JobTrigger;
  /** Why it was queued (#4529): stated by the door that built its request. */
  startedAs: JobStartedAs;
  /** The person whose request queued it: set only for ADMIN and COMMISSIONER, while their account exists. */
  startedBy?: BackgroundJobStarter;
  /** When its latest try started (#1861), or a retry of its failed items (#4495); unset until it is first claimed. */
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
  /**
   * Of a job that reads a provider's feed (#4494): how many rows it used, and how many it could not
   * and set aside. The runner ends the job by them (`endOfItems`), as the ledger ended its sync run,
   * so the two never answer differently. The count is not kept on the job: a sync's is its run's
   * `errorCount`, with each failed row and its reason among the run's change rows.
   */
  feedRows?: ItemCounts;
  /** Only a job type with items answers item errors (`BackgroundJobOutcomeWithItems`). */
  itemErrors?: never;
}

/**
 * What the handler of a job type with items reports (#4476; `BackgroundJobTypeDefinition.items`):
 * the same, and of its items how many were done and each that was not. The handler never throws
 * for one item; throwing means the run failed. The job runner ends the job by `endOfItems`.
 */
export interface BackgroundJobOutcomeWithItems extends Omit<BackgroundJobOutcome, 'itemErrors'> {
  itemErrors?: BackgroundJobItemsAnswer;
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
  /** Why it was queued (#4529): what the door that built the request states. */
  startedAs: JobStartedAs;
  /** What its work is about (#3309), set by the queue from the payload; none for a type that names none. */
  subject?: BackgroundJobSubject;
}

/** What a job's work is about (#3309): a typed reference to one thing, never a string built from it. */
export interface BackgroundJobSubject {
  kind: BackgroundJobSubjectKind;
  id: string;
}

/** The job types whose definition has a fact, by their codes: what a read of the jobs filters on. */
function codesWhere(definitions: readonly BackgroundJobTypeDefinition[], has: (definition: BackgroundJobTypeDefinition) => boolean): BackgroundJobType[] {
  return definitions.filter(has).map((definition) => definition.code);
}

/** The job types whose failure for good needs a root admin (#3309): the ones Findings shows. */
export function backgroundJobTypesNeedingAdmin(definitions: readonly BackgroundJobTypeDefinition[]): BackgroundJobType[] {
  return codesWhere(definitions, (definition) => definition.finalFailure === BackgroundJobFinalFailure.NEEDS_ADMIN);
}

/** The job types whose failure for good the next run replaces (#3309): their failed jobs go by age alone. */
export function backgroundJobTypesReplacedByNextRun(definitions: readonly BackgroundJobTypeDefinition[]): BackgroundJobType[] {
  return codesWhere(definitions, (definition) => definition.finalFailure === BackgroundJobFinalFailure.NEXT_RUN_REPLACES);
}

/**
 * The ends that leave work of a job undone (#3309, #4495): it FAILED, or it finished with some of
 * its items not done. Of a type whose failure needs a root admin, such a job is on Findings until it
 * is retried, closed, or a newer success of its subject does its work.
 */
export const JOB_ENDS_WITH_WORK_UNDONE = [BackgroundJobStatus.FAILED, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS] as const satisfies readonly BackgroundJobStatus[];

/**
 * How serious an open job is on Findings (#3309, #4495): an ERROR when it FAILED, as none of its
 * work is done until a root admin acts; a WARNING when it finished and some of its items were not
 * done. Either needs action while open, so it counts in Issues.
 */
export function failedJobFindingSeverity(status: BackgroundJobStatus): ProviderSyncFindingSeverity {
  return status === BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS ? ProviderSyncFindingSeverity.WARNING : ProviderSyncFindingSeverity.ERROR;
}

/**
 * The job types that are provider syncs (#3383): those that record their tries as provider sync
 * runs (`BackgroundJobTypeDefinition.recordsSyncRuns`), the one fact both read. A job that reads box
 * scores for ratings gives way while one is due, so the feed's own syncs go first.
 */
export function providerSyncJobTypes(definitions: readonly BackgroundJobTypeDefinition[]): BackgroundJobType[] {
  return codesWhere(definitions, (definition) => definition.recordsSyncRuns);
}

/**
 * Who runs this failed job again (#4476, #4529; architecture's answer 2 on #4468): its type's
 * `rerunBy`, and for work a schedule starts, why this one job was queued. A run of the schedule is
 * the schedule's; a person's own request (a root admin's Sync now) is theirs to press again; a
 * follow-up to a change, which the schedule may never read, is the queue's. The job runner tries a
 * failed job again only when this answers QUEUE. It reads no trigger.
 */
export function whoRerunsFailedJob(definition: Pick<BackgroundJobTypeDefinition, 'rerunBy'>, startedAs: JobStartedAs): BackgroundJobRerunBy {
  if (definition.rerunBy !== BackgroundJobRerunBy.SCHEDULE) return definition.rerunBy;
  switch (startedAs) {
    case JobStartedAs.SCHEDULE_RUN: return BackgroundJobRerunBy.SCHEDULE;
    case JobStartedAs.OWN_REQUEST: return BackgroundJobRerunBy.STARTER;
    case JobStartedAs.FOLLOW_UP: return BackgroundJobRerunBy.QUEUE;
  }
}

/**
 * A job's declared status moves (#3160). A runner claims a QUEUED job, or a RUNNING one whose lease
 * ran out, into RUNNING; a try ends it SUCCEEDED, COMPLETED_WITH_ITEM_ERRORS (#4476: it finished,
 * some of its items were done and some were not) or FAILED, or puts it back QUEUED for a later try;
 * a root admin requeues a FAILED one, puts one with failed items back to RUNNING so it waits on
 * them again (#4495), or closes either without running it again (#3309). SUCCEEDED and CLOSED are
 * final. Written only in the background job repository adapter.
 */
export const BACKGROUND_JOB_STATUS_MOVES = {
  [BackgroundJobStatus.QUEUED]: [BackgroundJobStatus.RUNNING],
  [BackgroundJobStatus.RUNNING]: [BackgroundJobStatus.RUNNING, BackgroundJobStatus.QUEUED, BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, BackgroundJobStatus.FAILED],
  [BackgroundJobStatus.SUCCEEDED]: [],
  [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]: [BackgroundJobStatus.RUNNING, BackgroundJobStatus.CLOSED],
  [BackgroundJobStatus.FAILED]: [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING, BackgroundJobStatus.CLOSED],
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
 * A root admin's retry of a job's failed items (#4495), on the same job: it waits on them again and
 * closes again by the same rule. From either end that can leave an item failed.
 */
export const RETRY_FAILED_ITEMS_OF_JOB: BackgroundJobStatusMove<typeof BackgroundJobStatus.RUNNING> = {
  from: JOB_ENDS_WITH_WORK_UNDONE,
  to: BackgroundJobStatus.RUNNING,
};

/**
 * A root admin's close of a job that failed, or finished with item errors, without running it again
 * (#3309, #4495): its failure is known and needs nothing more, so it leaves Findings. Its items stay
 * as they ended. Recorded with who closed it and when.
 */
export const CLOSE_FAILED_JOB: BackgroundJobStatusMove<typeof BackgroundJobStatus.CLOSED> = {
  from: JOB_ENDS_WITH_WORK_UNDONE,
  to: BackgroundJobStatus.CLOSED,
};

/** Whether a root admin may close a job of this status (#3309): one `CLOSE_FAILED_JOB` moves from. */
export function canCloseBackgroundJob(status: BackgroundJobStatus): boolean {
  return (CLOSE_FAILED_JOB.from as readonly BackgroundJobStatus[]).includes(status);
}

/**
 * Whether a root admin may run this job again (#2432, #4495): one that FAILED, or one that finished
 * with item errors and holds its items as rows (`itemCount` is set), whose failed items run again.
 * A job in parts keeps no items to run, so one that finished with item errors is not retried.
 */
export function canRetryBackgroundJob(job: Pick<BackgroundJob, 'status' | 'itemCount'>): boolean {
  return (REQUEUE_FAILED_JOB.from as readonly BackgroundJobStatus[]).includes(job.status)
    || (job.itemCount !== undefined && (RETRY_FAILED_ITEMS_OF_JOB.from as readonly BackgroundJobStatus[]).includes(job.status));
}

/** The job types of one Activity kind. */
function backgroundJobTypesOfKind(definitions: readonly BackgroundJobTypeDefinition[], kind: BackgroundJobKind): BackgroundJobType[] {
  return codesWhere(definitions, (definition) => definition.kind === kind);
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
 * job that FAILED or completed with item errors (#4476), every sync, and every job a person started. Each list widens the read: a job
 * matching any one of them is shown.
 */
export interface BackgroundJobAttention {
  statuses: readonly BackgroundJobStatus[];
  types: readonly BackgroundJobType[];
  triggers: readonly JobTrigger[];
}

/** The one rule for what needs a root admin's eye on Activity (#3297), its syncs read off the job types' definitions. */
export function activityAttention(definitions: readonly BackgroundJobTypeDefinition[]): BackgroundJobAttention {
  return {
    statuses: JOB_ENDS_WITH_WORK_UNDONE,
    types: backgroundJobTypesOfKind(definitions, BackgroundJobKind.SYNC),
    // The triggers that name a person: a root admin's or a commissioner's.
    triggers: [JobTrigger.ADMIN, JobTrigger.COMMISSIONER] satisfies readonly PersonJobTrigger[],
  };
}

/** The unnarrowed grid's window: the last day. */
export const ACTIVITY_DEFAULT_WINDOW_HOURS = 24;

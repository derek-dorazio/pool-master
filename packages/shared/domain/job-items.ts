import { BackgroundJobStep, JobItemStatus, JobRetryRuns, type BackgroundJobSubjectKind, type JobErrorType } from '@poolmaster/contract';
import { endOfItems, errorTypeOfNoItemDone, ItemsEnd } from './background-job-items';
import type { BackgroundJobTypeDefinition } from './background-job-type-definition';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * Job items (#4552): a job whose work is a set of subjects lists them once, and each becomes a
 * `JobItem`, a unit of work with its own transaction, its own tries, its own result and its own
 * error. The job ends from its own items, written only by the job runner at the job's close.
 *
 * A job item is not a sync run's row. A sync run's row is a line of a run's record of what one
 * write did; it has no status and nothing claims it. Never "item" for both.
 *
 * What never happens: an item writes any job's row; an item lists items; a job keeps a counter of
 * its items; a reader works out a job's end from its items. The runner works the end out once, at
 * the close, from one grouped count (`jobEndOfItems`).
 */
export interface JobItem {
  id: string;
  /** The job it is an item of. */
  jobId: string;
  /** What it is about: a row by id, or one of a fixed set by code. Exactly one. */
  subject: JobItemSubject;
  /** Its name when it was listed, a copy for the record. Shown, never parsed or matched. */
  name: string;
  status: JobItemStatus;
  /** When it is due: at once, or after a failed try or a wait. */
  runAt: Date;
  /** Tries so far, counting the one in progress. */
  attempts: number;
  /** While RUNNING, until when the claiming task holds it; past this it is due again. */
  leaseUntil?: Date;
  /** When its latest try started. */
  startedAt?: Date;
  /** When it SUCCEEDED or FAILED. */
  completedAt?: Date;
  /** How many rows a SUCCEEDED item changed. */
  changedCount?: number;
  /** Why its latest try failed: the kind, and the error's text. */
  errorType?: JobErrorType;
  lastError?: string;
  createdAt: Date;
}

/**
 * What a job item is about: a typed reference to one row (no foreign key, so an item outlives what
 * it was about), or the code of one of a fixed set that is not a row. Never a string built from either.
 */
export type JobItemSubject =
  | { kind: BackgroundJobSubjectKind; id: string; code?: undefined }
  | { code: string; kind?: undefined; id?: undefined };

/** One item as a job's list step answers it: what it is about, and its name for the record. */
export interface JobItemRequest {
  subject: JobItemSubject;
  /** Taken from the read that lists the items, never a second query. Shown, never parsed or matched. */
  name: string;
}

/**
 * A job item's declared status moves. An item slot claims a QUEUED item, or a RUNNING one whose
 * lease ran out, into RUNNING; a try ends it SUCCEEDED or FAILED, or puts it back QUEUED for a
 * later try or a wait. SUCCEEDED is final. FAILED goes back to QUEUED only by a root admin's
 * retry (#4495, `RETRY_FAILED_ITEM`). Written only in the job item table's adapter.
 */
export const JOB_ITEM_STATUS_MOVES = {
  [JobItemStatus.QUEUED]: [JobItemStatus.RUNNING],
  [JobItemStatus.RUNNING]: [JobItemStatus.RUNNING, JobItemStatus.QUEUED, JobItemStatus.SUCCEEDED, JobItemStatus.FAILED],
  [JobItemStatus.SUCCEEDED]: [],
  [JobItemStatus.FAILED]: [JobItemStatus.QUEUED],
} as const satisfies StatusMoves<JobItemStatus>;

/** The status an item is listed in. */
export const JOB_ITEM_INITIAL_STATUS = JobItemStatus.QUEUED;

/** A declared move of an item's status: into `To`, or any declared move. */
export type JobItemStatusMove<To extends JobItemStatus = JobItemStatus> = To extends JobItemStatus
  ? ([To] extends [AnyStatusMove<typeof JOB_ITEM_STATUS_MOVES>['to']] ? StatusMove<typeof JOB_ITEM_STATUS_MOVES, To> : never)
  : never;

/**
 * A root admin's retry of a failed item (#4495): due again with its tries reset, on the same job. An
 * item that is done has no such move.
 */
export const RETRY_FAILED_ITEM: JobItemStatusMove<typeof JobItemStatus.QUEUED> = { from: [JobItemStatus.FAILED], to: JobItemStatus.QUEUED };

/** The statuses of an item with work left (#4495): what an opened job lists first. */
export const JOB_ITEM_NOT_DONE_STATUSES = [JobItemStatus.FAILED, JobItemStatus.RUNNING, JobItemStatus.QUEUED] as const;

/**
 * The steps of a job with items, and their moves (#4552). Its list saves its items and moves it to
 * ITEMS, or straight to CLOSE when there were none; the close claim moves it from ITEMS to CLOSE,
 * and CLOSE is the last step it reaches. A root admin's retry of its failed items (#4495) is the one
 * move back, from CLOSE to ITEMS: the same job waits on them and closes again.
 *
 * `step` in every status of a job whose type has items:
 *
 * | Job status | `step` |
 * |---|---|
 * | QUEUED, first try or a retry of its list | LIST |
 * | QUEUED, a retry of a close that threw | CLOSE |
 * | RUNNING | LIST, then ITEMS, then CLOSE; put back by a retry of its failed items, ITEMS, then CLOSE |
 * | FAILED before its list committed | LIST |
 * | SUCCEEDED, COMPLETED_WITH_ITEM_ERRORS, FAILED by its close, CLOSED | CLOSE |
 *
 * A CHECK constraint holds what the database can: ITEMS only with RUNNING and no lease. Written
 * only in the job table's adapter; read to decide anything only by `jobDueFor`.
 */
type BackgroundJobStepMoves = {
  readonly [BackgroundJobStep.LIST]: readonly [typeof BackgroundJobStep.ITEMS, typeof BackgroundJobStep.CLOSE];
  readonly [BackgroundJobStep.ITEMS]: readonly [typeof BackgroundJobStep.CLOSE];
  readonly [BackgroundJobStep.CLOSE]: readonly [typeof BackgroundJobStep.ITEMS];
};

/**
 * The step a job of this type is queued at: LIST for a type whose items are claimed, none for any
 * other. The job table's adapter writes it with the job's first status.
 */
export function initialBackgroundJobStep(definition: Pick<BackgroundJobTypeDefinition, 'itemsRun'>): typeof BackgroundJobStep.LIST | null {
  return definition.itemsRun === null ? null : BackgroundJobStep.LIST;
}

/** A declared move of a job's step into `To`. */
export type BackgroundJobStepMove<To extends typeof BackgroundJobStep.ITEMS | typeof BackgroundJobStep.CLOSE> = StatusMove<BackgroundJobStepMoves, To>;

/** How many of a job's items are in each status: one grouped count, read at the job's close and when a root admin opens the job. */
export type JobItemCounts = Readonly<Record<JobItemStatus, number>>;

/** A job's first failed item, as its close reads it for the job's own error text. */
export interface FirstFailedJobItem {
  name: string;
  errorType: JobErrorType;
  lastError: string;
}

/** How a job with items ends, worked out at its close. */
export type JobEndOfItems =
  | { end: typeof ItemsEnd.COMPLETED }
  | { end: typeof ItemsEnd.COMPLETED_WITH_ITEM_ERRORS; itemErrorCount: number }
  | { end: typeof ItemsEnd.FAILED; itemErrorCount: number; error: string; errorType: JobErrorType };

/**
 * How a job ends from its own items (#4552): the one rule (`endOfItems`) applied to the close's
 * grouped count. Every item done is Completed; at least one done and one failed is Completed with
 * item errors; none done is Failed, "Not one item was done", which the queue never tries again
 * since each item had its own tries. The job runner calls it at the close and nothing else does.
 */
export function jobEndOfItems(counts: JobItemCounts, failedKinds: readonly JobErrorType[], firstFailed: FirstFailedJobItem | null): JobEndOfItems {
  const failed = counts[JobItemStatus.FAILED];
  const end = endOfItems({ done: counts[JobItemStatus.SUCCEEDED], failed });
  if (end === ItemsEnd.COMPLETED) return { end };
  if (end === ItemsEnd.COMPLETED_WITH_ITEM_ERRORS) return { end, itemErrorCount: failed };
  const first = firstFailed === null ? '' : `, the first ${firstFailed.name}: ${firstFailed.lastError}`;
  return {
    end,
    itemErrorCount: failed,
    error: `Not one item was done: ${failed} failed${first}`,
    errorType: errorTypeOfNoItemDone(failedKinds.map((errorType) => ({ errorType }))),
  };
}

/**
 * What a root admin's retry of a job does (#4495), told before it is taken and answered by it: the
 * whole job runs again, or only failed items do, on the same job, while `itemsDone` stay done.
 */
export type JobRetryConsequence =
  | { runs: typeof JobRetryRuns.WHOLE_JOB }
  | { runs: typeof JobRetryRuns.FAILED_ITEMS; itemsToRun: number; itemsDone: number };

/** The one rule for what a retry does, from how many failed items it runs and the job's item counts (null for a job with none). */
export function jobRetryConsequence(itemsToRun: number, counts: JobItemCounts | null): JobRetryConsequence {
  if (counts === null || itemsToRun === 0) return { runs: JobRetryRuns.WHOLE_JOB };
  return { runs: JobRetryRuns.FAILED_ITEMS, itemsToRun, itemsDone: counts[JobItemStatus.SUCCEEDED] };
}

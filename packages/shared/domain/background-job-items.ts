import { JobErrorType } from '@poolmaster/contract';

/**
 * A job's or a sync run's items, and how it ends when some of them failed (#4476).
 *
 * Most jobs are not all or nothing: a league's events sync takes several Seasons, and one that
 * cannot be written does not undo the others. So a run has three ends, saved apart by its status
 * owner: Completed (every item done), Completed with item errors (it finished; some items were not
 * done, each recorded with why), and Failed (the run itself could not do its work).
 *
 * `endOfItems` is the one rule for which end it is. The job runner calls it for a job and the sync
 * run ledger calls it for a run; nothing else works an end out, and no reader decides from a count.
 */

/** One item of a job that was not done: which one, what kind of failure, and its text. */
export interface BackgroundJobItemError {
  /** Which of the job's items, in the job's own words: the name of its part. Shown, never parsed. */
  name: string;
  /** The id of the row the item is about, where it is about one (a Season of a league's events). Never built into `name`. */
  subjectId?: string;
  /** What kind of failure it was, classified as a job's own error is (`jobErrorTypeOf`). */
  errorType: JobErrorType;
  /** The error's text. */
  error: string;
}

/**
 * What a handler of a job type with items answers of them (`BackgroundJobOutcomeWithItems.itemErrors`):
 * how many were done, and each that was not. It never throws for one item; throwing means the run failed.
 */
export interface BackgroundJobItemsAnswer {
  /** How many items this run did. An item that needed nothing done is done. */
  done: number;
  /** Every item that was not done. Not capped here: the codec caps what is kept. */
  failed: readonly BackgroundJobItemError[];
}

/** How many items a run did, and how many it could not. */
export interface ItemCounts {
  done: number;
  failed: number;
}

/** How a run of items ends. */
export const ItemsEnd = {
  /** Every item was done, or there were none. */
  COMPLETED: 'COMPLETED',
  /** At least one item was done and at least one was not. */
  COMPLETED_WITH_ITEM_ERRORS: 'COMPLETED_WITH_ITEM_ERRORS',
  /** Items were taken and not one was done: the source answered and nothing was usable. */
  FAILED: 'FAILED',
} as const;
export type ItemsEnd = (typeof ItemsEnd)[keyof typeof ItemsEnd];

/**
 * The one rule (#4476, architecture's ruling d): at least one item done and at least one failed is
 * Completed with item errors; none done and at least one failed is Failed; no failed item is
 * Completed, a run with no items at all included.
 */
export function endOfItems(items: ItemCounts): ItemsEnd {
  if (items.failed === 0) return ItemsEnd.COMPLETED;
  return items.done > 0 ? ItemsEnd.COMPLETED_WITH_ITEM_ERRORS : ItemsEnd.FAILED;
}

/** The error kinds that say the source did not answer, as opposed to answering with something unusable. */
const SOURCE_DID_NOT_ANSWER: readonly JobErrorType[] = [JobErrorType.RATE_LIMITED, JobErrorType.TIMEOUT, JobErrorType.PROVIDER_ERROR];

/**
 * The error kind of a run that ends Failed because not one of its items was done: NO_ITEM_DONE,
 * the source answered and nothing was usable. When every item failed of the same kind and that
 * kind says the source did not answer (the provider was down for every Season), it is that kind:
 * the run could not read its source.
 */
export function errorTypeOfNoItemDone(failed: readonly Pick<BackgroundJobItemError, 'errorType'>[]): JobErrorType {
  const [first] = failed;
  if (first !== undefined && SOURCE_DID_NOT_ANSWER.includes(first.errorType) && failed.every((item) => item.errorType === first.errorType)) return first.errorType;
  return JobErrorType.NO_ITEM_DONE;
}

/**
 * How many failed items a job's result or a run's details keeps, and how many FAILED change rows a
 * sync run keeps (#4494). The count beside the status
 * (`BackgroundJob.itemErrorCount`, `ProviderSyncRun.errorCount`) carries the rest, so one bad feed
 * cannot write a megabyte row.
 */
export const ITEM_ERRORS_KEPT = 50;

/** How many characters of one item's error text are kept. */
export const ITEM_ERROR_TEXT_KEPT = 500;

/** The failed items as kept: how many there were in all, and the first `ITEM_ERRORS_KEPT` of them. */
export interface KeptItemErrors {
  count: number;
  items: BackgroundJobItemError[];
}

/** The key a job's `result` and a run's details hold the kept item errors under. */
const ITEM_ERRORS_KEY = 'itemErrors';

/**
 * The typed codec's write: the failed items as a job's `result` or a run's details keeps them,
 * capped, each text cut. Audit data read one job or run at a time; nothing filters or counts inside
 * it. Its read is added beside it, with the same shape, by the first screen that shows the items.
 */
export function keptItemErrors(failed: readonly BackgroundJobItemError[]): { [ITEM_ERRORS_KEY]: KeptItemErrors } {
  return {
    [ITEM_ERRORS_KEY]: {
      count: failed.length,
      items: failed.slice(0, ITEM_ERRORS_KEPT).map((item) => ({
        name: item.name,
        ...(item.subjectId !== undefined && { subjectId: item.subjectId }),
        errorType: item.errorType,
        error: item.error.slice(0, ITEM_ERROR_TEXT_KEPT),
      })),
    },
  };
}

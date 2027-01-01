/**
 * The refusals of an action on a contest entry. In a file of their own so the submits, which
 * `ContestService` is not a load-time dependency of, can answer them as their own (#4313).
 */
import type { ApiErrorDetails } from '@poolmaster/contract';

/** The request properties an entry's name is typed in: the entry edit's `name`, a submit's or a picks save's `entryName` (#4312). */
export type EntryNameField = ApiErrorDetails<'CONTEST_ENTRY_NAME_DUPLICATE'>['field'];


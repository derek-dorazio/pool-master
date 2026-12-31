/**
 * The refusals of an action on a contest entry. In a file of their own so the submits, which
 * `ContestService` is not a load-time dependency of, can answer them as their own (#4313).
 */
import type { ApiErrorDetails, PlainErrorCode } from '@poolmaster/contract';

/** An action on a contest entry its contest refuses, by the API's code. */
export class ContestEntryOperationError extends Error {
  constructor(reason: string, readonly code: PlainErrorCode) {
    super(reason);
    this.name = 'ContestEntryOperationError';
  }
}

/** The request properties an entry's name is typed in: the entry edit's `name`, a submit's or a picks save's `entryName` (#4312). */
export type EntryNameField = ApiErrorDetails<'CONTEST_ENTRY_NAME_DUPLICATE'>['field'];

/** The refusal of a name another of the team's entries in the contest has, naming the property the refused request typed it in. */
export class EntryNameTakenError extends Error {
  readonly code = 'CONTEST_ENTRY_NAME_DUPLICATE';
  readonly details: ApiErrorDetails<'CONTEST_ENTRY_NAME_DUPLICATE'>;

  constructor(field: EntryNameField) {
    super('You already have another entry with that name in this contest');
    this.name = 'EntryNameTakenError';
    this.details = { field };
  }
}

/** Why an entry's guess is refused: the contest has no tiebreaker, the guess is outside its range (#2018), or it would be cleared (#4323). */
type EntryGuessRefusalCode = 'CONTEST_TIEBREAKER_MISSING' | 'CONTEST_TIEBREAKER_NOT_TAKEN' | 'CONTEST_TIEBREAKER_OUT_OF_RANGE';

/** The refusal of a tiebreaker guess the contest does not take. */
export class EntryGuessRefusedError extends Error {
  readonly details: ApiErrorDetails<EntryGuessRefusalCode> = { field: 'tiebreakerValue' };

  constructor(reason: string, readonly code: EntryGuessRefusalCode) {
    super(reason);
    this.name = 'EntryGuessRefusedError';
  }
}

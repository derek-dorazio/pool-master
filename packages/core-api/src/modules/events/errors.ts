/**
 * The one error type for the event-core operations (#236): an event, its rounds, its
 * field, its tiers and valuations. Each carries its contract code and HTTP status, so a
 * handler maps any of them the same way.
 */
import type { ApiErrorCode } from '@poolmaster/contract';
export class SportEventError<Code extends ApiErrorCode = ApiErrorCode> extends Error {
  constructor(
    message: string,
    /** Typed by the literal it is made with, so a caller can name the codes a function answers (#3833). */
    readonly code: Code,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'SportEventError';
  }
}

/** Whether `error` is a SportEventError of any code: `instanceof` alone would type its code as `any`. */
export function isSportEventError(error: unknown): error is SportEventError {
  return error instanceof SportEventError;
}

/**
 * 409 FIELD_ROW_NOT_IN_FIELD (#3708): a hand tier move or price set on field rows out of the field
 * (`isInField`). Such a row keeps what it held when it left, and there is nothing to place.
 */
export function notInFieldError(sportEventId: string, rowIds: readonly string[]): SportEventError {
  return new SportEventError(`Out of sport event ${sportEventId}'s field, so not placed by hand: ${rowIds.join(', ')}.`, 'FIELD_ROW_NOT_IN_FIELD', 409);
}

/** A field row id that is no row on the event's field. */
export function notOnFieldError(sportEventId: string, rowId: string): SportEventError {
  return new SportEventError(`Not on sport event ${sportEventId}'s field: ${rowId}.`, 'EVENT_PARTICIPANT_NOT_FOUND', 404);
}

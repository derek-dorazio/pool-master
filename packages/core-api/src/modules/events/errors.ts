/**
 * The one error type for the event-core operations (#236): an event, its rounds, its
 * field, its tiers and valuations. Each carries its contract code and HTTP status, so a
 * handler maps any of them the same way.
 */
import type { ApiErrorCode } from '@poolmaster/contract';
export class SportEventError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'SportEventError';
  }
}

/**
 * 409 FIELD_ROW_NOT_IN_FIELD (#3708): a hand tier move or price set on field rows out of the field
 * (`isInField`). Such a row keeps what it held when it left, and there is nothing to place.
 */
export function notInFieldError(sportEventId: string, rowIds: readonly string[]): SportEventError {
  return new SportEventError(`Out of sport event ${sportEventId}'s field, so not placed by hand: ${rowIds.join(', ')}.`, 'FIELD_ROW_NOT_IN_FIELD', 409);
}

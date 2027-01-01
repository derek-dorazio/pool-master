/**
 * Refusals more than one event-core service answers with (#236), each made in one place.
 */
import { CodedError } from '@poolmaster/shared/domain';

/**
 * 409 FIELD_ROW_NOT_IN_FIELD (#3708): a hand tier move or price set on field rows out of the field
 * (`isInField`). Such a row keeps what it held when it left, and there is nothing to place.
 */
export function notInFieldError(sportEventId: string, rowIds: readonly string[]): CodedError {
  return new CodedError('FIELD_ROW_NOT_IN_FIELD', `Out of sport event ${sportEventId}'s field, so not placed by hand: ${rowIds.join(', ')}.`);
}

/** A field row id that is no row on the event's field. */
export function notOnFieldError(sportEventId: string, rowId: string): CodedError {
  return new CodedError('EVENT_PARTICIPANT_NOT_FOUND', `Not on sport event ${sportEventId}'s field: ${rowId}.`);
}

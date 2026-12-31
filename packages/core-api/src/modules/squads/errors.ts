/**
 * The squads module's error types, in their own file rather than in `service.ts`.
 *
 * `squad-name.ts` throws `SquadOperationError` and `service.ts` imports `squad-name.ts`, so
 * while the class lived in `service.ts` the two files formed a runtime import cycle. Errors
 * depend on nothing in the module, so they are the right half to lift out: everything can
 * import them and they import nothing back.
 */
import type { ApiErrorCode, ApiErrorDetails, PlainErrorCode } from '@poolmaster/contract';

export class SquadOperationError extends Error {
  code: PlainErrorCode;
  readonly statusCode = 400;

  constructor(message: string, code: PlainErrorCode) {
    super(message);
    this.name = 'SquadOperationError';
    this.code = code;
  }
}

export class SquadNotFoundError extends Error {
  readonly code: ApiErrorCode = 'SQUAD_NOT_FOUND';
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'SquadNotFoundError';
  }
}

/** The request properties a team name is typed in: a team save's `name`, a join's `teamName` (#4312). */
export type SquadNameField = ApiErrorDetails<'SQUAD_NAME_TAKEN'>['field'];

/** The refusal of a team name another team in the league already holds, naming the property the refused request typed it in. */
export class SquadNameTakenError extends Error {
  readonly code = 'SQUAD_NAME_TAKEN';
  readonly statusCode = 400;
  readonly details: ApiErrorDetails<'SQUAD_NAME_TAKEN'>;

  constructor(name: string, field: SquadNameField) {
    super(`Someone in this league already uses the name "${name}"`);
    this.name = 'SquadNameTakenError';
    this.details = { field };
  }
}

/** The refusal of a second team for a member who already has an active one in the league. */
export function activeSquadConflictError(): SquadOperationError {
  return new SquadOperationError('User already belongs to a squad in this league', 'SQUAD_MEMBERSHIP_CONFLICT');
}

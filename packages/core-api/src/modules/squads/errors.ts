/**
 * The squads module's error types, in their own file rather than in `service.ts`.
 *
 * `squad-name.ts` throws `SquadOperationError` and `service.ts` imports `squad-name.ts`, so
 * while the class lived in `service.ts` the two files formed a runtime import cycle. Errors
 * depend on nothing in the module, so they are the right half to lift out: everything can
 * import them and they import nothing back.
 */
import type { ApiErrorCode } from '@poolmaster/shared/dto';

export class SquadOperationError extends Error {
  code: ApiErrorCode;
  readonly statusCode = 400;

  constructor(message: string, code: ApiErrorCode = 'SQUAD_OPERATION_INVALID') {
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

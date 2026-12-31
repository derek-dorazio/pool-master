import type { ApiErrorCode } from '@poolmaster/contract';

/**
 * An action on a contest entry its contest refuses, by the API's code. In a file of its own so the
 * submits, which `ContestService` is not a load-time dependency of, can answer it as their own (#4313).
 */
export class ContestEntryOperationError extends Error {
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'ContestEntryOperationError';
    this.code = code;
  }
}

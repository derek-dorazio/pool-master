import type { ApiErrorCode, ErrorDetailsArgs } from '@poolmaster/contract';

/**
 * A refusal of the sport catalog. Made with its code's typed details when the code carries them
 * (`ApiErrorDetailsByCode`, #3557), and with none otherwise: the compiler holds both.
 */
export class SportCatalogError<C extends ApiErrorCode = ApiErrorCode> extends Error {
  readonly details: ErrorDetailsArgs<C>[0];

  constructor(
    message: string,
    readonly code: C,
    readonly statusCode: number,
    ...details: ErrorDetailsArgs<C>
  ) {
    super(message);
    this.name = 'SportCatalogError';
    this.details = details[0];
  }
}

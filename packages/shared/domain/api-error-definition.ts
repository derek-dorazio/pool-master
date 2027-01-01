import type { ApiErrorCode, ApiErrorKind, ErrorDetailsArgs } from '@poolmaster/contract';

/**
 * What an error code is: one object per `ApiErrorCode`, holding every fact that is true of the
 * code itself and changes only with a deployment (#4434;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*; `rules/service-rules.md` §7 *Error Handling*).
 *
 * A code names one refusal or failure, and it has one kind wherever it is thrown. Nothing else
 * states a fact about a code: no HTTP status beside a throw, no status on an error class, no list
 * of codes "that mean not found" or "that a retry cannot fix". The API's error handler turns the
 * kind into the HTTP status, in its one table, and sends the kind on the error envelope.
 *
 * What is NOT on the definition, and why:
 * - The HTTP status. It is transport: one table from kind to status in `core/error-handler.ts`.
 * - The shape of a code's `details`, and the request field or offered step they name. That is
 *   the contract's payload shape per code (`ApiErrorDetailsByCode`), keyed by the same code.
 * - Words a person reads. Those are display strings keyed by the code (`error.<CODE>`).
 *
 * How code gets one: the error handler and a job that must decide whether to try again ask
 * `ApiErrorDefinitionReader`. A service or a domain function never needs it to refuse: it throws
 * `CodedError` with the code, and the code's facts are read where the error is answered.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface ApiErrorDefinition {
  /** Which error code this is. The key an envelope, a log line and a sync run hold; never the definition. */
  readonly code: ApiErrorCode;
  /**
   * What it means when the API answers with the code, in English, for developers, agents and
   * logs. Fixed text with no values in it (no id, name or number of the request), so it is safe
   * to send: it is the envelope's `message`. Not a display string: no screen shows it.
   */
  readonly description: string;
  /** What kind of answer the code is. One code, one kind, on every route that answers it. */
  readonly kind: ApiErrorKind;
  /**
   * Whether doing the same thing again, unchanged, can succeed without anyone acting first.
   * Read by whoever would retry: a caller of the API deciding whether to send the same request
   * again, and a background job deciding whether a failed read is tried again (true) or fails
   * the job for good (false). False for a refusal that stands until a person changes the
   * request or the data it is about.
   */
  readonly retryable: boolean;
}

/**
 * The one error a service or a domain function throws to refuse or fail with a code (#4434). It
 * carries the code, the code's typed details where the code has them (`ApiErrorDetailsByCode`),
 * and nothing else: no HTTP status and no kind, which are read from the code's definition where
 * the error is answered.
 *
 * `logMessage` is what happened, with the ids and values that help someone reading the log. It
 * is never sent: the envelope's `message` is the definition's fixed `description`.
 *
 * Don't subclass it per module or per code, and don't add a status. Code that must tell one
 * refusal from another reads `error.code`.
 */
export class CodedError<Code extends ApiErrorCode = ApiErrorCode> extends Error {
  readonly details: ErrorDetailsArgs<Code>[0];

  constructor(
    /** Typed by the literal it is made with, so a caller can name the codes a function answers. */
    readonly code: Code,
    logMessage: string,
    ...details: ErrorDetailsArgs<Code>
  ) {
    super(logMessage);
    this.name = 'CodedError';
    this.details = details[0];
  }
}

/** Whether a caught value is a refusal with a code; `instanceof` alone narrows its code to `any`. */
export function isCodedError(error: unknown): error is CodedError {
  return error instanceof CodedError;
}

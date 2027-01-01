import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { displayString, hasDisplayString, type DisplayStringKey, type DisplayStringValues, type ErrorContext } from '@poolmaster/contract/display-strings';
import { z } from 'zod';
import { isApiErrorCode, type ApiErrorCode } from '@poolmaster/contract';
import type { ErrorEnvelope } from '@/lib/api';

/**
 * Shared user-facing error-message extraction for SDK / mutation responses. The words for an API
 * error code come from the display strings (`rules/ux-rules.md` §16 *Display Strings*); the
 * backend's own message is for logs and never shown.
 */

/** The generic sentence: the display string of `INTERNAL_ERROR`. */
const DEFAULT_FALLBACK = displayString('error.INTERNAL_ERROR');

/**
 * The one runtime check that a value is the backend's standard error envelope
 * (`{ error: { code, kind, message, details? } }`, `zErrorEnvelope` in the
 * shared DTOs). Every backend error path sends this shape.
 */
export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  return zErrorEnvelope.safeParse(value).success;
}

/**
 * Whether an error carries a particular API error code: an `ApiError`, or a raw SDK error
 * payload that is the backend envelope. The code is typed by the API's own list, so a check
 * for a code the API no longer sends fails typecheck instead of silently never matching.
 */
export function hasErrorCode(error: unknown, code: ApiErrorCode): boolean {
  if (error instanceof ApiError) {
    return error.code === code;
  }
  return isErrorEnvelope(error) && error.error.code === code;
}

export type ExtractErrorMessageOptions = {
  /** Message to show when the error carries no API error code. */
  fallback?: string;
  /**
   * The screen's own wording of some codes (`errorContext` in the display strings), tried in
   * order before the code's own message: `'pickEm'`, or `['bracketEntry', 'contestSetup']`.
   */
  context?: ErrorContext | readonly ErrorContext[];
  /** The words a context's placeholders take, such as the sport's `{{match}}`. */
  values?: DisplayStringValues;
};

/**
 * The words for an API error code: the first of the screen's contexts with wording for it
 * (`error.<CODE>.<context>`), else the code's own message (`error.<CODE>`).
 */
export function errorCodeMessage(
  code: ApiErrorCode,
  options?: Pick<ExtractErrorMessageOptions, 'context' | 'values'>,
): string {
  const contexts: readonly ErrorContext[] = options?.context === undefined
    ? []
    : typeof options.context === 'string' ? [options.context] : options.context;
  const contextKey = contexts
    .map((context) => `error.${code}.${context}`)
    .find((key) => hasDisplayString(key));
  // The key is chosen at run time, so its placeholders cannot be checked here; each screen's
  // values are typed where it builds them.
  const lookUp = displayString as (key: DisplayStringKey, values?: DisplayStringValues) => string;
  return lookUp((contextKey ?? `error.${code}`) as DisplayStringKey, options?.values);
}

/**
 * Pulls a user-facing message off an SDK / mutation error.
 *
 * - `ApiError` with a code the API lists: `errorCodeMessage` — the screen's context wording,
 *   else the code's display string. The backend's message is never shown.
 * - `ApiError` with no code, or one this build does not know: `fallback`.
 * - Any other `Error` (a network failure, a client-side check): its `message`, or `fallback`
 *   when empty.
 * - `null` / `undefined`: `fallback`.
 *
 * `fallback` defaults to the generic "Something went wrong" sentence.
 */
export function extractErrorMessage(
  // Unknown, not Error: a generated read's options type its error as the API's error envelope,
  // though what the client throws is the `ApiError` below, made from that envelope.
  error: unknown,
  options?: ExtractErrorMessageOptions,
): string {
  const fallback = options?.fallback ?? DEFAULT_FALLBACK;

  if (error instanceof ApiError) {
    return error.code !== undefined && isApiErrorCode(error.code) ? errorCodeMessage(error.code, options) : fallback;
  }

  return (error instanceof Error && error.message) || fallback;
}

/**
 * An SDK refusal as a real `Error`, made once by the client's error interceptor (`lib/api.ts`),
 * so every rejected SDK call throws one. A payload that is the backend error envelope contributes
 * its code, message and details; anything else (a proxy's HTML page) leaves them unset. The
 * message is for logs: screens show `extractErrorMessage`, which reads the code.
 */
export class ApiError extends Error {
  readonly code?: string;
  readonly details?: unknown;
  /** The HTTP status the API answered with, where the client knew it: what tells a refusal (4xx) from a server fault (5xx). */
  readonly status?: number;

  constructor(payload: unknown, status?: number) {
    const envelope = isErrorEnvelope(payload) ? payload.error : undefined;
    super(envelope?.message ?? DEFAULT_FALLBACK);
    this.name = 'ApiError';
    this.code = envelope?.code;
    this.details = envelope?.details;
    this.status = status;
  }
}

/** Answers that say "not now" rather than "no": the request took too long (408), or came too often (429). */
const NOT_NOW: readonly number[] = [408, 429];

/**
 * Whether the API answered and said no (4xx), so asking again would get the same answer. False
 * where trying again may work: a fault of its own (5xx), no answer at all, a request that took
 * too long or a rate limit. The one rule for offering Try again, for reads and writes alike.
 */
export function isRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status !== undefined && error.status < 500 && !NOT_NOW.includes(error.status);
}

/** The code of a "not now" answer, whose own words say what to do; undefined for any other error. */
export function notNowCodeOf(error: unknown): ApiErrorCode | undefined {
  return error instanceof ApiError && error.status !== undefined && NOT_NOW.includes(error.status) ? refusalCodeOf(error) : undefined;
}

/**
 * A 2xx answer with an empty body where the API declares one (every 2xx but 204): thrown by the
 * client's response interceptor, so no call site checks for missing data. Its message is the
 * display string screens show.
 */
export class ApiUnexpectedAnswerError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(displayString('page.shared.answerUnexpected'));
    this.name = 'ApiUnexpectedAnswerError';
    this.status = status;
  }
}

/**
 * A refusal as `errorDetailsOf` (`@poolmaster/contract/error-details`) reads it: its code and
 * details, from the SDK's `ApiError` or an error envelope; undefined for anything else (#3557).
 */
export function refusalOf(error: unknown): { code?: string; details?: unknown } | undefined {
  if (error instanceof ApiError) return { code: error.code, details: error.details };
  return isErrorEnvelope(error) ? error.error : undefined;
}

/** The code the API answered with, where it is one this build has words for. */
export function refusalCodeOf(error: ApiError): ApiErrorCode | undefined {
  return error.code !== undefined && isApiErrorCode(error.code) ? error.code : undefined;
}

const IssuePathsSchema = z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) }));

/**
 * Where each of a refusal's validation issues points: the paths of the Zod issues a 400 carries
 * as its envelope's `details` (a SETTINGS_INVALID save, say). None for any other error.
 */
export function errorIssuePaths(error: unknown): (string | number)[][] {
  const details = error instanceof ApiError ? error.details : isErrorEnvelope(error) ? error.error.details : undefined;
  const parsed = IssuePathsSchema.safeParse(details);
  return parsed.success ? parsed.data.map(({ path }) => path) : [];
}

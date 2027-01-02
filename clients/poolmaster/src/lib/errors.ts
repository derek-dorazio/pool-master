import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { displayString, filledDisplayString, hasDisplayString, type DisplayStringKey, type DisplayStringValues, type ErrorContext, type ErrorScreenValues } from '@poolmaster/contract/display-strings';
import { refusalFactsOf } from '@poolmaster/contract/error-details';
import { z } from 'zod';
import { ApiErrorKind, isApiErrorCode, type ApiErrorCode } from '@poolmaster/contract';
import type { ErrorEnvelope } from '@/lib/api';
import { getLogger } from './logger';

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

export type ExtractErrorMessageOptions = {
  /** Message to show when the error carries no API error code. */
  fallback?: string;
  /**
   * The screen's own wording of some codes (`errorContext` in the display strings), tried in
   * order before the code's own message: `'pickEm'`, or `['bracketEntry', 'contestSetup']`.
   */
  context?: ErrorContext | readonly ErrorContext[];
  /** The words a context's placeholders take, such as the sport's `{{match}}`. A fact of the refusal comes from its details, never from the screen. */
  values?: ErrorScreenValues;
};

/** The first of the screen's contexts with wording for a code (`error.<CODE>.<context>`), else the code's own (`error.<CODE>`), filled; undefined when a placeholder has no value. */
function codeWords(code: ApiErrorCode, { context, values }: Pick<ExtractErrorMessageOptions, 'context' | 'values'>, facts: DisplayStringValues): string | undefined {
  const contexts: readonly ErrorContext[] = context === undefined ? [] : typeof context === 'string' ? [context] : context;
  const contextKey = contexts.map((name) => `error.${code}.${name}`).find((key) => hasDisplayString(key));
  return filledDisplayString((contextKey ?? `error.${code}`) as DisplayStringKey, { ...values, ...facts });
}

/**
 * The words for an API error code with no error in hand. A code whose words name a fact of the
 * refusal reads the generic sentence here: word the error itself with `extractErrorMessage`.
 */
export function errorCodeMessage(
  code: ApiErrorCode,
  options: Pick<ExtractErrorMessageOptions, 'context' | 'values'> = {},
): string {
  return codeWords(code, options, {}) ?? DEFAULT_FALLBACK;
}

/** The refusals already logged as missing a fact their words name: a screen words its error on every render. */
const loggedUnfilled = new WeakSet<ApiError>();

/**
 * The words for the API's refusal: its code's, with the facts they name read from the refusal's
 * own details (#4729). Undefined for a code this build does not know, and, logged once, when the
 * answer lacks a fact the words name: the caller's sentence then stands.
 */
export function apiRefusalWords(error: ApiError, options: Pick<ExtractErrorMessageOptions, 'context' | 'values'> = {}): string | undefined {
  const { code } = error;
  if (code === undefined || !isApiErrorCode(code)) return undefined;
  const words = codeWords(code, options, refusalFactsOf(error));
  if (words === undefined && !loggedUnfilled.has(error)) {
    loggedUnfilled.add(error);
    getLogger().child({ feature: 'errors' }).error({ action: 'refusal.wordsUnfilled', data: { code } }, "A refusal's answer lacks a fact its words name");
  }
  return words;
}

/**
 * Pulls a user-facing message off an SDK / mutation error.
 *
 * - `ApiError` with a code the API lists: the screen's context wording, else the code's display
 *   string, its placeholders filled from the refusal's own details. The backend's message is never shown.
 * - `ApiError` with no code, one this build does not know, or one whose answer lacks a fact its
 *   words name: `fallback`.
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
    return apiRefusalWords(error, options) ?? fallback;
  }

  return (error instanceof Error && error.message) || fallback;
}

/**
 * An SDK refusal as a real `Error`, made once by the client's error interceptor (`lib/api.ts`),
 * so every rejected SDK call throws one. A payload that is the backend error envelope contributes
 * its code, kind, message and details; anything else (a proxy's HTML page) leaves them unset. The
 * message is for logs: screens show `extractErrorMessage`, which reads the code.
 */
export class ApiError extends Error {
  readonly code?: string;
  /** What kind of answer it is, as the API states it: what tells a refusal from a "not now" and a fault. Unset when the answer is not the API's. */
  readonly kind?: ApiErrorKind;
  readonly details?: unknown;
  /** The HTTP status the API answered with, where the client knew it. For logs: a screen goes by `kind`. */
  readonly status?: number;

  constructor(payload: unknown, status?: number) {
    const envelope = isErrorEnvelope(payload) ? payload.error : undefined;
    super(envelope?.message ?? DEFAULT_FALLBACK);
    this.name = 'ApiError';
    this.code = envelope?.code;
    this.kind = envelope?.kind;
    this.details = envelope?.details;
    this.status = status;
  }
}

/** What an answer that failed means to the person: see `meaningOf`. */
type ErrorMeaning = 'notThere' | 'noAccess' | 'deadLink' | 'conflict' | 'no' | 'notNow' | 'fault';

/**
 * What an error's kind means to the person. All but the last two are the API saying no, as it would
 * again: the thing is not there, it is not this viewer's to see or change, the emailed link is dead,
 * or it does not go with what is stored now; `no` is any other refusal. `notNow`: the same request
 * goes through shortly and the code's own words say what to do. `fault`: something broke and trying
 * again may work. The one place a failed read or write is sorted, by every kind, so a kind the API
 * adds does not compile until it is placed here. A screen asks one of the questions below and names
 * no kind, code or status number (`rules/react-ui-rules.md` §3 *Required Patterns*).
 */
function meaningOf(kind: ApiErrorKind): ErrorMeaning {
  switch (kind) {
    case ApiErrorKind.NOT_FOUND:
      return 'notThere';
    case ApiErrorKind.NO_ACCESS:
      return 'noAccess';
    case ApiErrorKind.INVALID_LINK:
      return 'deadLink';
    case ApiErrorKind.CONFLICT:
      return 'conflict';
    case ApiErrorKind.NOT_SIGNED_IN:
    case ApiErrorKind.INVALID_REQUEST:
    case ApiErrorKind.VALIDATION:
    case ApiErrorKind.PLAN_LIMIT:
      return 'no';
    case ApiErrorKind.RATE_LIMIT:
    case ApiErrorKind.BUSY:
      return 'notNow';
    case ApiErrorKind.INTERNAL:
      return 'fault';
  }
}

/** What an error means; a fault where no answer arrived, or the answer is not the API's (a proxy's page). */
function meaningOfError(error: unknown): ErrorMeaning {
  return error instanceof ApiError && error.kind !== undefined ? meaningOf(error.kind) : 'fault';
}

/**
 * Whether the API answered and said no, so asking again would get the same answer. False where
 * trying again may work: a fault of its own, a "not now", no answer at all, or an answer that is
 * not the API's (a proxy's page). The one rule for offering Try again, for reads and writes alike.
 */
export function isRefusal(error: unknown): error is ApiError & { readonly kind: ApiErrorKind } {
  const meaning = meaningOfError(error);
  return meaning !== 'notNow' && meaning !== 'fault';
}

/** Whether what was asked for is not there, or not where this viewer can find it. */
export function isNotThere(error: unknown): error is ApiError {
  return meaningOfError(error) === 'notThere';
}

/** Whether it is there and not this viewer's to see or change. */
export function isNoAccess(error: unknown): error is ApiError {
  return meaningOfError(error) === 'noAccess';
}

/** Whether the link an email carried is unknown, expired or already used. */
export function isDeadLink(error: unknown): boolean {
  return meaningOfError(error) === 'deadLink';
}

/** Whether it was refused for what is stored now, such as a save by someone else since this was read. */
export function isConflict(error: unknown): boolean {
  return meaningOfError(error) === 'conflict';
}

/** The code of a "not now" answer, whose own words say what to do; undefined for any other error. */
export function notNowCodeOf(error: unknown): ApiErrorCode | undefined {
  return error instanceof ApiError && meaningOfError(error) === 'notNow' ? refusalCodeOf(error) : undefined;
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
export function errorAnswerOf(error: unknown): { code?: string; details?: unknown } | undefined {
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

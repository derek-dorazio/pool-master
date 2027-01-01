import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ErrorEnvelope } from '@poolmaster/shared/dto/errors.dto';
import type { ApiErrorDefinitionReader } from '@poolmaster/shared/db';
import type { ApiErrorDefinition } from '@poolmaster/shared/domain';
import { buildRequestLogBindings } from './logger';
import { ApiErrorKind, isApiErrorCode, isDetailedErrorCode, type ApiErrorCode, type ErrorDetailsArgs } from '@poolmaster/contract';

/**
 * How every error the API answers is turned into its HTTP status and its envelope (#4434;
 * `rules/service-rules.md` §7 *Error Handling*).
 *
 * A refusal is thrown as a code (`CodedError`). The code's definition (`ApiErrorDefinition`, read
 * through `ApiErrorDefinitionReader`) states its kind, and `HTTP_STATUS_BY_KIND` below is the one
 * place a kind becomes an HTTP status. Nothing else in the API decides a status: not a throw
 * site, not an error class, not a handler. The envelope carries the code, the kind and the
 * definition's fixed description as its `message`; the thrown error's own message, which may
 * name ids and values, goes to the log only.
 */

/**
 * The HTTP status of each kind of answer: the only table of HTTP error statuses in the API.
 * Exhaustive over `ApiErrorKind`, so a new kind does not compile until it has a status.
 */
export const HTTP_STATUS_BY_KIND = {
  [ApiErrorKind.NOT_SIGNED_IN]: 401,
  [ApiErrorKind.NO_ACCESS]: 403,
  [ApiErrorKind.NOT_FOUND]: 404,
  [ApiErrorKind.INVALID_LINK]: 400,
  [ApiErrorKind.INVALID_REQUEST]: 400,
  [ApiErrorKind.VALIDATION]: 422,
  [ApiErrorKind.CONFLICT]: 409,
  [ApiErrorKind.PLAN_LIMIT]: 403,
  [ApiErrorKind.RATE_LIMIT]: 429,
  [ApiErrorKind.BUSY]: 503,
  [ApiErrorKind.INTERNAL]: 500,
} as const satisfies Record<ApiErrorKind, number>;

declare module 'fastify' {
  interface FastifyInstance {
    /** What each error code is: set once by `answerErrorsWith`, read by the error handler and `sendError`. */
    apiErrorDefinitions: ApiErrorDefinitionReader;
  }
}

/**
 * Makes `app` answer every error through the definitions: the composition root calls it once,
 * before any route, with the reader it built. A test that builds its own Fastify instance calls
 * it with the same reader (`tests/support/api-error-definitions.ts`).
 */
export function answerErrorsWith(app: FastifyInstance, definitions: ApiErrorDefinitionReader): void {
  app.decorate('apiErrorDefinitions', definitions);
  app.setErrorHandler(globalErrorHandler);
}

/**
 * What the handler receives: our own errors carry a listed `code` and, where the code has them
 * (`ApiErrorDetailsByCode`, #3557), its `details`. Fastify's and its plugins' errors carry a
 * `code` of their own, a `statusCode` and, for a refused request schema, `validation`. The
 * handler reads those fields and never the error's class name.
 *
 * `statusCode` on one of our own errors is ignored: the older error classes still carry one
 * until #4435 removes them, and the code's kind decides the status whatever it says.
 */
export type ErrorLike = Error & {
  code?: string;
  statusCode?: number;
  validation?: unknown;
  details?: unknown;
};

/**
 * The kind of an error that carries no code of ours: one Fastify or one of its plugins raised
 * before any of our code ran (an unknown route, a body it could not parse, a token it could not
 * verify). Such an error is born with a status and nothing else, so its status is read once,
 * here, to name its kind; the answer's status is then the kind's, like any other. An error with
 * neither a listed code nor a 4xx status is a fault of ours.
 */
function kindOfUnlistedError(error: ErrorLike): ApiErrorKind {
  const status = error.statusCode;
  if (typeof status !== 'number' || status < 400 || status >= 500) return ApiErrorKind.INTERNAL;
  if (status === 401) return ApiErrorKind.NOT_SIGNED_IN;
  if (status === 403) return ApiErrorKind.NO_ACCESS;
  if (status === 404) return ApiErrorKind.NOT_FOUND;
  if (status === 429) return ApiErrorKind.RATE_LIMIT;
  return ApiErrorKind.INVALID_REQUEST;
}

/** An answer's code, kind and fixed message. */
interface Answer {
  code: string;
  kind: ApiErrorKind;
  message: string;
}

function answerOf(definition: ApiErrorDefinition): Answer {
  return { code: definition.code, kind: definition.kind, message: definition.description };
}

/**
 * What a client is told for an error: a listed code's own definition. An error with no listed
 * code answers as `INTERNAL_ERROR`, or as `BAD_REQUEST` with the kind its origin gave it
 * (`kindOfUnlistedError`); Fastify's own `FST_ERR_*` code is sent as it is, so a client can still
 * tell an unsupported media type from an oversized body. Any other runtime code (a Prisma
 * `P2002`, a Node `ECONNREFUSED`) is an internal detail and stays in the log.
 */
function answerOfError(error: ErrorLike, definitions: ApiErrorDefinitionReader): Answer {
  if (error.code !== undefined && isApiErrorCode(error.code)) return answerOf(definitions.definitionOf(error.code));
  const kind = kindOfUnlistedError(error);
  if (kind === ApiErrorKind.INTERNAL) return answerOf(definitions.definitionOf('INTERNAL_ERROR'));
  const fallback = definitions.definitionOf('BAD_REQUEST');
  return { code: error.code?.startsWith('FST_ERR_') ? error.code : fallback.code, kind, message: fallback.description };
}

function envelopeOf(answer: Answer, details: unknown): ErrorEnvelope {
  return {
    error: {
      code: answer.code,
      kind: answer.kind,
      message: answer.message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

/**
 * What a refusal's `details` carry: the typed details of a code that has them
 * (`ApiErrorDetailsByCode`, #3557), or the issues of a request that did not fit its schema or
 * that a rule refused (the `validation` Fastify or a service put on the error), so a form shows
 * each on its field. Any other error's details stay in the log.
 */
function detailsOfError(error: ErrorLike, answer: Answer): unknown {
  if (isDetailedErrorCode(answer.code)) return error.details;
  return answer.kind === ApiErrorKind.INVALID_REQUEST || answer.kind === ApiErrorKind.VALIDATION ? error.validation : undefined;
}

/** The envelope and HTTP status an error is answered with. */
function createErrorAnswer(error: ErrorLike, definitions: ApiErrorDefinitionReader): { statusCode: number; envelope: ErrorEnvelope } {
  const answer = answerOfError(error, definitions);
  return { statusCode: HTTP_STATUS_BY_KIND[answer.kind], envelope: envelopeOf(answer, detailsOfError(error, answer)) };
}

/**
 * A refused request's Zod issues as its `details`: where each points and what it says, so a
 * form shows a check the published schema cannot carry (a refine across fields) on its field.
 */
function issueDetails(error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }): Array<{ path: Array<string | number>; message: string }> {
  return error.issues.map(({ path, message }) => ({
    path: path.map((segment) => (typeof segment === 'number' ? segment : String(segment))),
    message,
  }));
}


function sendAnswer(reply: FastifyReply, code: ApiErrorCode, details: unknown) {
  const answer = answerOf(reply.server.apiErrorDefinitions.definitionOf(code));
  return reply.status(HTTP_STATUS_BY_KIND[answer.kind]).send(envelopeOf(answer, details));
}

/**
 * Sends a refusal from a hook or a handler that cannot throw it. A code that carries details
 * (`ApiErrorDetailsByCode`, #3557) is sent with them, typed by the code; any other code with none.
 *
 * `statusCode` and `message` are accepted and ignored (#4434): the status is the code's kind's
 * and the message is its definition's description. Both parameters, and the handler `catch`
 * blocks that call this to translate a thrown error, go in #4435; new code throws `CodedError`.
 */
export function sendError<C extends ApiErrorCode>(
  reply: FastifyReply,
  _statusCode: number,
  code: C,
  _message: string,
  ...details: ErrorDetailsArgs<C>
) {
  return sendAnswer(reply, code, details[0]);
}

/** Sends a refusal a route's own parse made, with the parse's issues as its `details` (`issueDetails`): they, not the message, say which field and why. */
export function sendValidationIssues(
  reply: FastifyReply,
  code: ApiErrorCode,
  error: Parameters<typeof issueDetails>[0],
) {
  return sendAnswer(reply, code, issueDetails(error));
}

export function globalErrorHandler(
  error: ErrorLike,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const { statusCode, envelope } = createErrorAnswer(error, request.server.apiErrorDefinitions);
  const isFault = envelope.error.kind === ApiErrorKind.INTERNAL;
  const logger = request.contextLogger;
  const logPayload = {
    action: isFault ? 'http.request.failed.unexpected' : 'http.request.failed.expected',
    statusCode,
    errorCode: envelope.error.code,
    errorKind: envelope.error.kind,
    err: error,
    data: {
      ...buildRequestLogBindings(request),
      ...(error.validation !== undefined ? { validation: error.validation } : {}),
    },
  };

  if (isFault) {
    logger.error(logPayload, 'Unhandled request error');
  } else {
    logger.warn(logPayload, 'Request completed with expected error');
  }

  reply.status(statusCode).send(envelope);
}

/**
 * Error code definitions for tests (#4434): the reader the app's composition root builds, so no
 * test writes a definition by hand (`packages/shared/domain/static-data/README.md`).
 */
import type { FastifyInstance } from 'fastify';
import type { ApiErrorKind, ApiErrorCode } from '@poolmaster/contract';
import { apiErrorDefinitions } from '../../packages/core-api/src/composition/definitions';
import { answerErrorsWith, HTTP_STATUS_BY_KIND } from '../../packages/core-api/src/core/error-handler';

export { apiErrorDefinitions };

/** Makes a Fastify instance a test built itself answer errors as the app does. */
export function answerErrorsAsTheAppDoes(app: FastifyInstance): void {
  answerErrorsWith(app, apiErrorDefinitions);
}

/**
 * What a hand-built reply or request needs for the error handler and `sendError` to answer
 * through it: its `server`. Only the definitions are there, as on a `fastify-doubles` double.
 */
const server: Partial<FastifyInstance> = { apiErrorDefinitions };
export const errorAnsweringServer = server as FastifyInstance;

/** The HTTP status the API answers a code with: its kind's. For a test that states the status a refusal answers. */
export function statusOf(code: ApiErrorCode): number {
  return HTTP_STATUS_BY_KIND[apiErrorDefinitions.definitionOf(code).kind];
}

/** The kind a code's definition states. */
export function kindOf(code: ApiErrorCode): ApiErrorKind {
  return apiErrorDefinitions.definitionOf(code).kind;
}

/** The fixed message the API sends for a code: its definition's description. */
export function messageOf(code: ApiErrorCode): string {
  return apiErrorDefinitions.definitionOf(code).description;
}

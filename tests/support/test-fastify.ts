import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { answerErrorsAsTheAppDoes } from './api-error-definitions';
import { FASTIFY_AJV_OPTIONS } from '../../packages/core-api/src/plugins/string-transforms';
import { FASTIFY_SCHEMA_CONTROLLER } from '../../packages/core-api/src/plugins/serializer-cache';
import { requestLoggingContext } from '../../packages/core-api/src/plugins/request-logging-context';

/**
 * A Fastify instance built as core-api's `index.ts` builds the app: the app's Ajv options and its
 * schema controller, which compiles each response serializer once and reuses it (#808, #2555).
 * Without the controller, every build compiles every serializer against every shared schema, and
 * a test app that registers real route modules can take most of a test's timeout to start (the
 * root admin contract suite's did, after #1185). Logging is off unless a test passes its own
 * `logger`; a test adds what else it needs, such as `trustProxy`. `composeApp` registers the app's
 * own plugins on it, so the integration helper's whole app starts from this one.
 */
export function bareTestFastify(options: FastifyServerOptions = {}): FastifyInstance {
  return Fastify({ logger: false, ajv: FASTIFY_AJV_OPTIONS, schemaController: FASTIFY_SCHEMA_CONTROLLER, ...options });
}

/**
 * `bareTestFastify` for a test that registers route modules itself: like the app, every request
 * carries its context logger (#3313: handlers log on it, with no fallback).
 */
export function buildTestFastify(options: FastifyServerOptions = {}): FastifyInstance {
  const app = bareTestFastify(options);
  void app.register(requestLoggingContext);
  // As the app does: errors are answered through the error code definitions (#4434).
  answerErrorsAsTheAppDoes(app);
  return app;
}

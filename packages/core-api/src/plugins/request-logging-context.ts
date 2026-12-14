import fp from 'fastify-plugin';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { createRequestContextLogger } from '../core/logger';

declare module 'fastify' {
  interface FastifyRequest {
    /** The request's logger with its context fields; set on every request by the plugin `composeApp` registers. */
    contextLogger: FastifyBaseLogger;
  }
}

// Sync, as the plugin registration and both hooks have nothing to await. A sync hook takes Fastify's
// `done` callback and calls it: one that does not leaves the request waiting for it, which is the
// hang a sync version without it once caused (tests/unit/core-api/client-log-service.test.ts).
function requestLoggingContextPlugin(fastify: FastifyInstance): void {
  // Declared here and set by the first hook below, so no handler runs without it.
  fastify.decorateRequest('contextLogger');

  fastify.addHook('onRequest', (request, _reply, done) => {
    request.contextLogger = createRequestContextLogger(request);
    done();
  });

  fastify.addHook('preHandler', (request, _reply, done) => {
    request.contextLogger = createRequestContextLogger(request);
    done();
  });
}

export const requestLoggingContext = fp(requestLoggingContextPlugin, {
  name: 'request-logging-context',
  fastify: '5.x',
});

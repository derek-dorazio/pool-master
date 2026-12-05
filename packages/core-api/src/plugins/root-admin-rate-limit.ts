/**
 * One per-address limit on every root admin route (#1834, #1858). A route is a root admin route
 * when `requireRootAdmin` guards it, as its own `onRequest` or through `restrictToRootAdmin` on
 * its module; each such route gets `ROOT_ADMIN_REQUESTS_PER_MINUTE` requests a minute from one
 * address, counted per route, and more answer 429 ROOT_ADMIN_RATE_LIMITED. A route that sets its
 * own `config.rateLimit` keeps it (Activity's retry, which queues a job, takes fewer). No module
 * registers a limiter of its own.
 *
 * Registered once at the root, before every module, so its route hook sees every route. The store
 * is per process, as the sign-in and password-reset limits are.
 */

import rateLimit from '@fastify/rate-limit';
import fp from 'fastify-plugin';
import type { FastifyInstance, RouteOptions } from 'fastify';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { ROOT_ADMIN_ONLY, requireRootAdmin } from '../core/root-admin-guard';

/**
 * Requests one address may make a minute on each root admin route. The admin screens make a
 * handful a page. The Load test data run is the busiest honest caller: loading a league's last
 * season sends about 300 a minute to its busiest route (participants, game results) in the
 * functional suites, so the limit leaves it twice that; its CLI waits out a 429 when a slower or
 * larger Load still meets it. A script hammering a route is held to ten a second.
 */
const ROOT_ADMIN_REQUESTS_PER_MINUTE = 600;

const ROOT_ADMIN_RATE_LIMIT = { max: ROOT_ADMIN_REQUESTS_PER_MINUTE, timeWindow: 60_000 } as const;

/** An address over a root admin route's requests for the minute. */
class RootAdminRateLimitError extends Error {
  readonly statusCode = 429;
  readonly code: ApiErrorCode = 'ROOT_ADMIN_RATE_LIMITED';

  constructor() {
    super('Too many requests from this address; try again in a minute.');
    this.name = 'RootAdminRateLimitError';
  }
}

/** Whether `requireRootAdmin` guards the route, as its own hook or its module's. */
function isRootAdminRoute(instance: FastifyInstance, routeOptions: RouteOptions): boolean {
  const own = routeOptions.onRequest;
  const guarded = Array.isArray(own) ? own.includes(requireRootAdmin) : own === requireRootAdmin;
  return guarded || instance.hasDecorator(ROOT_ADMIN_ONLY);
}

/** Every root admin route documents the 429, and says what sets it off. */
function documentLimit(routeOptions: RouteOptions, max: number): void {
  const schema = routeOptions.schema;
  if (schema === undefined) return;
  const note = ` More than ${max} requests a minute from one address answer 429 ROOT_ADMIN_RATE_LIMITED.`;
  // A new schema object, never a write into one: modules share response maps between routes.
  routeOptions.schema = {
    ...schema,
    ...(typeof schema.description === 'string' ? { description: schema.description + note } : {}),
    ...(schema.response !== undefined && typeof schema.response === 'object'
      ? { response: { ...(schema.response as Record<string, unknown>), 429: schemaRef('ErrorEnvelope') } }
      : {}),
  };
}

export const rootAdminRateLimitPlugin = fp(async (fastify: FastifyInstance) => {
  // Added before the limiter's own route hook, so the limiter reads the config set here.
  fastify.addHook('onRoute', function markRootAdminRoute(this: FastifyInstance, routeOptions) {
    if (!isRootAdminRoute(this, routeOptions)) return;
    const config = (routeOptions.config ?? {}) as { rateLimit?: { max: number; timeWindow: number } };
    const limit = config.rateLimit ?? ROOT_ADMIN_RATE_LIMIT;
    routeOptions.config = { ...config, rateLimit: limit };
    if (routeOptions.method !== 'HEAD') documentLimit(routeOptions, limit.max);
  });
  // Only the routes marked above get a limit; keyed by `request.ip`.
  await fastify.register(rateLimit, { global: false, errorResponseBuilder: () => new RootAdminRateLimitError() });
}, { name: 'root-admin-rate-limit' });

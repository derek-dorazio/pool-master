/**
 * #3227 — one request limit on every route, set by who may call it.
 *
 * When a route registers, this reads the access it declared (#3161; the auth guard has copied it
 * into the route's config by then) and gives the route the limit of its role from
 * `REQUEST_LIMITS` (`route-access.ts`, beside the roles it is typed by). A route of several roles takes the tightest of them. A route may declare a
 * tighter limit with its access (`access.limit`); a looser one stops the app from starting, and no
 * route opts out, webhooks included.
 *
 * A role that needs a session counts per user: the limit runs after the guard has admitted the
 * session, so a whole office behind one address is many callers, not one. `PUBLIC`,
 * `INVITE_HOLDER` and `WEBHOOK_SIGNED` count per address. Every route counts on its own.
 *
 * More than the limit in a minute answers 429 RATE_LIMITED with `Retry-After`. The count is per
 * process and a deploy empties it, as the sign-in and password-reset limits are, so the real
 * ceiling is the number times the running core-api tasks; a shared store is a later choice, only
 * if the task count grows. The sign-in, sign-up and password-reset limits stay: they count tries
 * at a credential, which is a different rule.
 *
 * Registered once at the root, after the auth guard and before every module, so its route hook
 * sees every route with its access already copied.
 */

import rateLimit from '@fastify/rate-limit';
import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest, RouteOptions } from 'fastify';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { admitsWithoutSession, REQUEST_LIMITS, type RequestLimit, type RouteAccess } from './route-access';

const MINUTE_MS = 60_000;

/** The limit of a route's roles: the tightest, when it names several. */
function roleLimit(access: RouteAccess): RequestLimit {
  return { perMinute: Math.min(...access.roles.map((role) => REQUEST_LIMITS[role].perMinute)) };
}

/** A route's limit: its own when it declares one, else its roles'. A declared limit looser than its roles' refuses to start. */
function routeLimit(access: RouteAccess, route: string): RequestLimit {
  const fromRoles = roleLimit(access);
  if (access.limit === undefined) return fromRoles;
  if (access.limit.perMinute > fromRoles.perMinute) {
    throw new Error(`${route} declares ${String(access.limit.perMinute)} requests a minute, looser than its role's ${String(fromRoles.perMinute)}: a route may only tighten its limit`);
  }
  return access.limit;
}

/** A caller over a route's requests for the minute. */
class RateLimitedError extends Error {
  readonly statusCode = 429;
  readonly code: ApiErrorCode = 'RATE_LIMITED';

  constructor() {
    super('Too many requests; try again in a minute.');
    this.name = 'RateLimitedError';
  }
}

/** A session role's caller is the signed-in user the guard admitted; anyone else, the address. */
function callerKey(perUser: boolean): (request: FastifyRequest) => string {
  return perUser ? (request) => request.authUser?.userId ?? request.ip : (request) => request.ip;
}

/**
 * Every route documents its 429, says what sets it off, and states its limit as `x-rate-limit`
 * (the route table test reads it there, as it reads `x-roles`).
 */
function documentLimit(routeOptions: RouteOptions, limit: RequestLimit, perUser: boolean): void {
  const schema = routeOptions.schema;
  if (schema === undefined) return;
  const caller = perUser ? 'one signed-in user' : 'one address';
  const note = ` More than ${String(limit.perMinute)} requests a minute from ${caller} answer 429 RATE_LIMITED.`;
  // A new schema object, never a write into one: modules share response maps between routes.
  const documented = {
    ...schema,
    'x-rate-limit': { perMinute: limit.perMinute, per: perUser ? 'user' : 'address' },
    ...(typeof schema.description === 'string' ? { description: schema.description + note } : {}),
    // A route with no response map (the health check) gets one holding only the 429.
    response: { ...(schema.response as Record<string, unknown> | undefined), 429: schemaRef('ErrorEnvelope') },
  };
  routeOptions.schema = documented;
}

export const requestLimitPlugin = fp(async (fastify: FastifyInstance) => {
  // Added before the limiter's own route hook, so the limiter reads the config set here.
  fastify.addHook('onRoute', function setRequestLimit(routeOptions) {
    const access = routeOptions.config?.access;
    // The auth guard refuses a route without access before this runs; an unknown path has no route.
    if (access === undefined) return;
    const limit = routeLimit(access, `${String(routeOptions.method)} ${routeOptions.url}`);
    const perUser = !admitsWithoutSession(access);
    routeOptions.config = {
      ...routeOptions.config,
      rateLimit: { max: limit.perMinute, timeWindow: MINUTE_MS, keyGenerator: callerKey(perUser) },
    };
    if (routeOptions.method !== 'HEAD') documentLimit(routeOptions, limit, perUser);
  });
  // `preHandler`, after the guard's own, so a session route counts the user it admitted.
  await fastify.register(rateLimit, {
    global: false,
    hook: 'preHandler',
    errorResponseBuilder: () => new RateLimitedError(),
  });
}, { name: 'request-limit', dependencies: ['auth-guard'] });

/**
 * #3227 — one request limit on every route, set by who may call it.
 *
 * When a route registers, this reads the access it declared (#3161; the auth guard has copied it
 * into the route's config by then) and gives the route the limit of its role from
 * `REQUEST_LIMIT_PROFILE` (`route-access.ts`, beside the roles it is typed by). A route of several
 * roles takes the tightest of them. A route may name a tighter profile with its access
 * (`access.limit`); a looser one stops the app from starting, and no route opts out, webhooks
 * included. The numbers are the system config's, handed in by the composition root (#4468).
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
import type { ApiErrorCode } from '@poolmaster/contract';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { admitsWithoutSession, REQUEST_LIMIT_PROFILE, RequestLimitProfile, type RouteAccess } from './route-access';

const MINUTE_MS = 60_000;

/** How strict a profile is: its place in the declared order, loosest first. */
function strictness(profile: RequestLimitProfile): number {
  return Object.values(RequestLimitProfile).indexOf(profile);
}

/** The limit of a route's roles: the tightest, when it names several. */
function roleLimit(access: RouteAccess): RequestLimitProfile {
  return access.roles
    .map((role) => REQUEST_LIMIT_PROFILE[role])
    .reduce((tightest, profile) => (strictness(profile) > strictness(tightest) ? profile : tightest));
}

/** A route's limit: its own when it names one, else its roles'. A named profile looser than its roles' refuses to start. */
function routeLimit(access: RouteAccess, route: string): RequestLimitProfile {
  const fromRoles = roleLimit(access);
  if (access.limit === undefined) return fromRoles;
  if (strictness(access.limit) < strictness(fromRoles)) {
    throw new Error(`${route} declares the ${access.limit} request limit, looser than its role's ${fromRoles}: a route may only tighten its limit`);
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

/** Requests one caller may make to one route in a minute, by profile. */
export interface RequestLimitOptions {
  readonly requestLimits: { readonly [Profile in RequestLimitProfile]: { readonly perMinute: number } };
}

/**
 * Every route documents its 429, says what sets it off, and names its limit's profile as
 * `x-rate-limit` (the route table test reads it there, as it reads `x-roles`). It is handed no
 * number, so the API document is the same under every override.
 */
function documentLimit(routeOptions: RouteOptions, profile: RequestLimitProfile, perUser: boolean): void {
  const schema = routeOptions.schema;
  if (schema === undefined) return;
  const caller = perUser ? 'one signed-in user' : 'one address';
  const note = ` Requests from ${caller} are limited by the \`${profile}\` profile; over it the answer is 429 RATE_LIMITED with Retry-After.`;
  // A new schema object, never a write into one: modules share response maps between routes.
  const documented = {
    ...schema,
    'x-rate-limit': { profile, per: perUser ? 'user' : 'address' },
    ...(typeof schema.description === 'string' ? { description: schema.description + note } : {}),
    // A route with no response map (the health check) gets one holding only the 429.
    response: { ...(schema.response as Record<string, unknown> | undefined), 429: schemaRef('ErrorEnvelope') },
  };
  routeOptions.schema = documented;
}

export const requestLimitPlugin = fp(async (fastify: FastifyInstance, { requestLimits }: RequestLimitOptions) => {
  // Added before the limiter's own route hook, so the limiter reads the config set here.
  fastify.addHook('onRoute', function setRequestLimit(routeOptions) {
    const access = routeOptions.config?.access;
    // The auth guard refuses a route without access before this runs; an unknown path has no route.
    if (access === undefined) return;
    const profile = routeLimit(access, `${String(routeOptions.method)} ${routeOptions.url}`);
    const perUser = !admitsWithoutSession(access);
    routeOptions.config = {
      ...routeOptions.config,
      rateLimit: { max: requestLimits[profile].perMinute, timeWindow: MINUTE_MS, keyGenerator: callerKey(perUser) },
    };
    if (routeOptions.method !== 'HEAD') documentLimit(routeOptions, profile, perUser);
  });
  // `preHandler`, after the guard's own, so a session route counts the user it admitted.
  await fastify.register(rateLimit, {
    global: false,
    hook: 'preHandler',
    errorResponseBuilder: () => new RateLimitedError(),
  });
}, { name: 'request-limit', dependencies: ['auth-guard'] });

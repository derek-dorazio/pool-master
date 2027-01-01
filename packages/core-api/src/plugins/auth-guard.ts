/**
 * Auth guard plugin — the one enforcer of every route's `access` (#3161, `route-access.ts`).
 *
 * - At boot (`onRoute`) it refuses a route that declares no access, copies the access into the
 *   route's config, and documents the route's session and roles in the API.
 * - `onRequest`, before validation: a root-admin-only route refuses everyone else with 401/403, so
 *   a non-admin's malformed request is not answered 400, which would tell them its shape.
 * - `preValidation`: a signed delivery (`WEBHOOK_SIGNED`) is checked by the route's verifier once
 *   its body is parsed and before its schema, so an unsigned caller learns nothing about its shape.
 * - `preHandler`: it verifies the access token and attaches the user, then checks the route's
 *   league, team or account role in its scope. A route open without a session skips both, reading
 *   an optional session where its reason says so.
 */

import fp from 'fastify-plugin';
import { verify, type JwtPayload } from 'jsonwebtoken';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import type { Credential } from '../core/config';
import { sendError } from '../core/error-handler';
import {
  isStateChangingMethod,
  readAccessCookie,
  readCsrfCookie,
} from '../core/session-cookies';
import type { ApiErrorCode } from '@poolmaster/contract';
import { JobTrigger } from '@poolmaster/shared/domain';
import { actsAs } from './request-job-start';
import {
  AccessRole,
  admitsWithoutSession,
  declaredAccess,
  noScreenSentence,
  effectiveRoles,
  enforceScopedAccess,
  verifyDelivery,
  isRootAdminOnly,
  readsOptionalSession,
  type RouteAccess,
} from './route-access';
import { REQUEST_LOGGING_CONTEXT } from './request-logging-context';
import { queryCeilingSentence } from '../core/request-query-usage';
import { readsWholeRefusal, readsWholeSentence, type ReadsWhole } from '../core/reads-whole';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuthUser {
  userId: string;
  email: string;
  isRootAdmin: boolean;
  sessionId: string | null;
}

// Extend Fastify request to carry auth context
declare module 'fastify' {
  interface FastifyContextConfig {
    /** The route's declared whole read, copied at boot (#2825): the integration index check reads it per request. */
    readsWhole?: ReadsWhole;
  }
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

/**
 * The signed-in user of a request the auth guard admitted (#153). Throws a 401
 * `AUTH_SESSION_REQUIRED` when there is none, which the global error handler sends.
 *
 * `authUser` is optional on every request because public routes have none, so an authenticated
 * handler must say it needs one. This is that statement, made once: if a route is ever added to
 * the public set, or made optional-auth, its handlers answer 401 instead of crashing with a
 * `TypeError` on `undefined` — and never pass `undefined` on as a user id.
 */
export function requireAuthUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw Object.assign(new Error('Authenticated session required'), {
      statusCode: 401,
      code: 'AUTH_SESSION_REQUIRED' satisfies ApiErrorCode,
    });
  }
  return request.authUser;
}

// ---------------------------------------------------------------------------
// Token reading
// ---------------------------------------------------------------------------

/** The access token a request carries: the Bearer header, else the session cookie. */
function readRequestAccessToken(request: FastifyRequest): string | undefined {
  const authHeader = request.headers.authorization;
  return authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : readAccessCookie(request.headers.cookie);
}

/**
 * Verifies an access token and returns the user it names. Throws when it is invalid or expired,
 * or when it does not name a user (#153).
 *
 * `verify` returns `string | JwtPayload`, whose `sub` and `email` are optional. A
 * signature-valid token without them used to become an authenticated request with an `undefined`
 * user id, which Prisma reads as "omit this filter" — a widened query rather than an error. Every
 * caller turns the throw into a 401.
 */
function verifyAccessToken(accessToken: string, jwtSecret: Credential): AuthUser {
  const payload = verify(accessToken, jwtSecret.reveal());
  if (typeof payload === 'string') {
    throw new Error('Access token payload is not an object');
  }
  const { sub, email, isRootAdmin, sid } = payload as JwtPayload & {
    email?: unknown;
    isRootAdmin?: unknown;
    sid?: unknown;
  };
  if (typeof sub !== 'string' || sub === '') {
    throw new Error('Missing user ID in token payload');
  }
  if (typeof email !== 'string') {
    throw new Error('Missing email in token payload');
  }
  return {
    userId: sub,
    email,
    isRootAdmin: isRootAdmin === true,
    sessionId: typeof sid === 'string' ? sid : null,
  };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/**
 * The API documents each route's access from its declaration (#2818, #3161), so the spec says it
 * rather than every route's schema: `x-roles` lists every role that may call the operation (root
 * admin included where a league or team role admits one) and the description says it in words; a route kept
 * with no screen carries `x-no-screen` and its sentence the same way (#3261). A
 * route open without a session needs no security (`[]`), or takes a session optionally
 * (`[{}, BearerAuth]`); every other route keeps the spec's global BearerAuth and documents the 401
 * it answers without one, unless it has no response map to document it in.
 */
function documentAccess(routeOptions: RouteOptions, access: RouteAccess): void {
  const roles = effectiveRoles(access);
  // A new schema object, never a write into one: modules share response maps between routes.
  const description = routeOptions.schema?.description;
  // A route kept with no screen says so in the document, from its declaration (#3261).
  const { noScreen, changesNothing, queryCeiling, readsWhole } = routeOptions;
  const kept = noScreen === undefined ? '' : ` ${noScreenSentence(noScreen)}`;
  // A write route over the query budget says so, from its declaration (#3830).
  const ceiling = queryCeiling === undefined ? '' : ` ${queryCeilingSentence(queryCeiling)}`;
  // A root admin read of a whole table says so, from its declaration (#2825).
  const whole = readsWhole === undefined ? '' : ` ${readsWholeSentence(readsWhole)}`;
  const schema = {
    ...routeOptions.schema,
    'x-roles': roles,
    ...(noScreen === undefined ? {} : { 'x-no-screen': noScreen }),
    // A POST that changes nothing says so, from its declaration: the unit-of-work plugin runs it
    // with none, so the declaration cannot outlive a write (#3274).
    ...(changesNothing === true ? { 'x-changes-nothing': true } : {}),
    // The query scaling check reads it to require the route's 2-against-20 case (#3830).
    ...(queryCeiling === undefined ? {} : { 'x-query-ceiling': queryCeiling }),
    ...(readsWhole === undefined ? {} : { 'x-reads-whole': readsWhole }),
    ...(typeof description === 'string' ? { description: `${description}${kept}${ceiling}${whole} Who may call: ${roles.join(', ')}.` } : {}),
  };
  if (admitsWithoutSession(access)) {
    routeOptions.schema = { ...schema, security: readsOptionalSession(access) ? [{}, { BearerAuth: [] }] : [] };
    return;
  }
  routeOptions.schema = schema;
  const response = schema.response;
  if (response === undefined || typeof response !== 'object' || response === null || '401' in response) return;
  routeOptions.schema = { ...schema, response: { ...(response as Record<string, unknown>), 401: schemaRef('ErrorEnvelope') } };
}

/**
 * The route's declared whole read, or undefined when it declares none (#2825). A declaration on a
 * route that writes, that others than a root admin may call, on no model's table or with no reason
 * stops the app from starting (`readsWholeRefusal`).
 */
function declaredReadsWhole(routeOptions: RouteOptions, access: RouteAccess): ReadsWhole | undefined {
  const { readsWhole } = routeOptions;
  if (readsWhole === undefined) return undefined;
  const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
  const refusal = readsWholeRefusal(readsWhole, { label: `${methods.join(',')} ${routeOptions.url}`, methods, rootAdminOnly: isRootAdminOnly(access) });
  if (refusal !== null) throw new Error(refusal);
  return readsWhole;
}

/**
 * A root-admin-only route, decided in `onRequest` (A10): the guard's `preHandler` comes after
 * validation, so it reads the token itself here. A root admin's request records ADMIN and the
 * admin on any job it queues (#1861).
 */
async function admitRootAdmin(request: FastifyRequest, reply: FastifyReply, jwtSecret: Credential): Promise<void> {
  const accessToken = readRequestAccessToken(request);
  if (!accessToken) {
    await sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    return;
  }
  let user: AuthUser;
  try {
    user = verifyAccessToken(accessToken, jwtSecret);
  } catch {
    await sendError(reply, 401, 'AUTH_ACCESS_TOKEN_INVALID', 'Invalid or expired access token');
    return;
  }
  if (user.isRootAdmin) {
    actsAs(request, JobTrigger.ADMIN);
    return;
  }
  request.contextLogger.warn(
    { action: 'rootAdmin.route.forbidden', data: { method: request.method, route: request.routeOptions.url } },
    'Rejected a root-admin route from a caller without the claim',
  );
  await sendError(reply, 403, 'ROOT_ADMIN_ACCESS_REQUIRED', 'Root-admin access is required');
}

/** What an unknown path asks for: a session, as before it answers 404 (no route, so no scope). */
const NOT_FOUND_ACCESS: RouteAccess = { roles: [AccessRole.SIGNED_IN] };

/** The access the guard copied into the route's config at boot. */
function accessOf(request: FastifyRequest): RouteAccess {
  const access = request.routeOptions.config.access;
  if (access !== undefined) return access;
  if (request.is404) return NOT_FOUND_ACCESS;
  // Every route added after the guard has one (`onRoute` below); a route added before it is a wiring mistake.
  throw new Error(`${request.method} ${request.routeOptions.url ?? request.url} was added before the auth guard and declares no access`);
}

export interface AuthGuardOptions {
  /** Verifies the access tokens the auth service signed with it. */
  readonly jwtSecret: Credential;
}

function authGuardPlugin(fastify: FastifyInstance, { jwtSecret }: AuthGuardOptions): void {

  // A route without access stops the app from starting (#3161); its access is kept in its config
  // for the hooks below, and documented.
  fastify.addHook('onRoute', (routeOptions) => {
    const access = declaredAccess(routeOptions);
    const readsWhole = declaredReadsWhole(routeOptions, access);
    routeOptions.config = { ...routeOptions.config, access, ...(readsWhole === undefined ? {} : { readsWhole }) };
    // A HEAD route copied from its GET arrives with its schema already documented.
    if (routeOptions.method !== 'HEAD') documentAccess(routeOptions, access);
  });

  fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (isRootAdminOnly(accessOf(request))) await admitRootAdmin(request, reply, jwtSecret);
  });

  fastify.addHook('preValidation', async (request: FastifyRequest, reply: FastifyReply) => {
    await verifyDelivery(accessOf(request), request, reply);
  });

  fastify.decorateRequest('authUser', undefined);

  function tryAttachOptionalAuthUser(request: FastifyRequest) {
    const accessToken = readRequestAccessToken(request);
    if (!accessToken) {
      return;
    }

    try {
      request.authUser = verifyAccessToken(accessToken, jwtSecret);
    } catch {
      // Optional auth binding should never block a public route.
    }
  }

  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const access = accessOf(request);
    if (admitsWithoutSession(access)) {
      if (readsOptionalSession(access)) {
        tryAttachOptionalAuthUser(request);
      }
      return;
    }

    const authHeader = request.headers.authorization;
    const accessToken = readRequestAccessToken(request);
    if (!accessToken) {
      return sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    }

    let authUser: ReturnType<typeof verifyAccessToken>;
    try {
      authUser = verifyAccessToken(accessToken, jwtSecret);
    } catch {
      return sendError(
        reply,
        401,
        'AUTH_ACCESS_TOKEN_INVALID',
        'Invalid or expired access token',
      );
    }

    const usingCookieSession = !authHeader?.startsWith('Bearer ');
    if (usingCookieSession && isStateChangingMethod(request.method)) {
      const csrfCookie = readCsrfCookie(request.headers.cookie);
      const csrfHeader = request.headers['x-csrf-token'];
      if (!csrfCookie || csrfHeader !== csrfCookie) {
        return sendError(reply, 403, 'AUTH_CSRF_INVALID', 'Missing or invalid CSRF token');
      }
    }

    request.authUser = authUser;
    await enforceScopedAccess(access, request, reply);
  });
}

export const authGuard = fp<AuthGuardOptions>(authGuardPlugin, {
  name: 'auth-guard',
  fastify: '5.x',
  // Its hooks log on the request's context logger, which has no fallback (#3313).
  dependencies: [REQUEST_LOGGING_CONTEXT],
});

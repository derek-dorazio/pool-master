/**
 * Auth guard plugin — Fastify preHandler that validates JWT access tokens.
 *
 * Decodes the Bearer token from the Authorization header, verifies it,
 * and attaches user context to the request.
 * A route that declares public access on itself (`config: { access: RouteAccess.PUBLIC }`) is skipped.
 */

import fp from 'fastify-plugin';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { readJwtSecret } from '../core/config';
import { sendError } from '../core/error-handler';
import {
  isStateChangingMethod,
  readAccessCookie,
  readCsrfCookie,
} from '../core/session-cookies';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { isPublicAccess, RouteAccess } from './route-access';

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
// Public routes: each declares it on itself (`config.access`, #2825)
// ---------------------------------------------------------------------------

/**
 * The access a route declares (`route-access.ts`). Read from the route the request matched, so a
 * public route is public under every spelling Fastify serves it at (#212: `prefixTrailingSlash`),
 * and a route that does not say so needs a session.
 */
function declaredAccess(config: { access?: RouteAccess } | undefined): RouteAccess | undefined {
  return config?.access;
}

// ---------------------------------------------------------------------------
// Token reading, shared with route-level guards that must decide before validation
// ---------------------------------------------------------------------------

/** The access token a request carries: the Bearer header, else the session cookie. */
export function readRequestAccessToken(request: FastifyRequest): string | undefined {
  const authHeader = request.headers.authorization;
  return authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : readAccessCookie(request.headers.cookie);
}

/**
 * Verifies an access token and returns the user it names. Throws when it is invalid or expired,
 * or when it does not name a user (#153).
 *
 * `jwt.verify` returns `string | JwtPayload`, whose `sub` and `email` are optional. A
 * signature-valid token without them used to become an authenticated request with an `undefined`
 * user id, which Prisma reads as "omit this filter" — a widened query rather than an error. Every
 * caller turns the throw into a 401.
 */
export function verifyAccessToken(accessToken: string, jwtSecret: string): AuthUser {
  const payload = jwt.verify(accessToken, jwtSecret);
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
 * The API documents which routes need a session (#2818), from each route's declared access, so the
 * spec says it rather than every route's schema: a public route's operation needs no security (`[]`),
 * or takes a session optionally (`[{}, BearerAuth]`); every other route keeps the spec's global
 * BearerAuth and documents the 401 it answers without one, unless it has no response map to
 * document it in.
 */
function documentSession(routeOptions: RouteOptions): void {
  const { schema } = routeOptions;
  const access = declaredAccess(routeOptions.config);
  // A new schema object, never a write into one: modules share response maps between routes.
  if (isPublicAccess(access)) {
    const optional = access === RouteAccess.PUBLIC_OPTIONAL_SESSION;
    routeOptions.schema = { ...schema, security: optional ? [{}, { BearerAuth: [] }] : [] };
    return;
  }
  const response = schema?.response;
  if (schema === undefined || response === undefined || typeof response !== 'object' || response === null || '401' in response) return;
  routeOptions.schema = { ...schema, response: { ...(response as Record<string, unknown>), 401: schemaRef('ErrorEnvelope') } };
}

function authGuardPlugin(fastify: FastifyInstance): void {
  // pool-master-rop.76.1 — single bootstrap source, throws if unset.
  const jwtSecret = readJwtSecret();

  fastify.addHook('onRoute', documentSession);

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
    const access = declaredAccess(request.routeOptions.config);
    if (isPublicAccess(access)) {
      if (access === RouteAccess.PUBLIC_OPTIONAL_SESSION) {
        tryAttachOptionalAuthUser(request);
      }
      return;
    }

    const authHeader = request.headers.authorization;
    const accessToken = readRequestAccessToken(request);
    if (!accessToken) {
      return sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    }

    try {
      const authUser = verifyAccessToken(accessToken, jwtSecret);

      const usingCookieSession = !authHeader?.startsWith('Bearer ');
      if (usingCookieSession && isStateChangingMethod(request.method)) {
        const csrfCookie = readCsrfCookie(request.headers.cookie);
        const csrfHeader = request.headers['x-csrf-token'];
        if (!csrfCookie || csrfHeader !== csrfCookie) {
          return sendError(reply, 403, 'AUTH_CSRF_INVALID', 'Missing or invalid CSRF token');
        }
      }

      request.authUser = authUser;
    } catch {
      return sendError(
        reply,
        401,
        'AUTH_ACCESS_TOKEN_INVALID',
        'Invalid or expired access token',
      );
    }
  });
}

export const authGuard = fp(authGuardPlugin, {
  name: 'auth-guard',
  fastify: '5.x',
});

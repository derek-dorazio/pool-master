/**
 * Auth guard plugin — Fastify preHandler that validates JWT access tokens.
 *
 * Decodes the Bearer token from the Authorization header, verifies it,
 * and attaches user context to the request.
 * Public routes (auth module, health check) are skipped automatically.
 */

import fp from 'fastify-plugin';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readJwtSecret } from '../core/config';
import { sendError } from '../core/error-handler';
import {
  isStateChangingMethod,
  readAccessCookie,
  readCsrfCookie,
} from '../core/session-cookies';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import type { UserRepository } from '@poolmaster/shared/db';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuthUser {
  userId: string;
  email: string;
  isRootAdmin: boolean;
  sessionId: string | null;
}

/** Where the guards read a caller's root-admin flag (A10): the user row, once per request. */
export type AuthUserReads = Pick<UserRepository, 'findById'>;

export interface AuthGuardOptions {
  users: AuthUserReads;
}

// Extend Fastify request to carry auth context
declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
  interface FastifyInstance {
    /** The auth guard's user reads, for the route-level guards that run before it. */
    authUserReads: AuthUserReads;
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
// Public route prefixes (these skip JWT validation)
// ---------------------------------------------------------------------------

const PUBLIC_ROUTES = new Set([
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  // #847 — password recovery is for someone who cannot sign in. The request answers the same
  // whether or not an account matches, and the confirm's token is its whole authority.
  'POST /api/v1/auth/password-reset/request',
  'POST /api/v1/auth/password-reset/confirm',
  // #903 A5 — putting back an old email address is for someone whose account was taken over;
  // the token from the email to that address is its whole authority.
  'POST /api/v1/auth/email-change/undo',
  'POST /api/v1/client-logs',
  // #844 — SES delivery events, posted by Amazon SNS. The SNS signature and this environment's
  // topic are the whole authority; the route refuses anything else with 403.
  'POST /api/v1/email/ses-events',
  // #1498 — BALLDONTLIE webhook notifications. The delivery's HMAC signature under this
  // environment's endpoint secret is the whole authority; the route refuses anything else with 403.
  'POST /api/v1/provider-webhooks/balldontlie',
  // #844 slice 5 — one-click unsubscribe from an email's link; its token is its whole authority
  // and can only turn one category of email off for one user.
  'POST /api/v1/email/unsubscribe',
  // #217 — registering against a squad-owner invitation. Public by necessity: the caller has no
  // account yet, which is the entire reason this route exists alongside
  // `POST /api/v1/team-invitations/accept`, which requires a session. It is not an open
  // registration hole — it needs a valid PENDING invite code, and it creates the account with the
  // email the commissioner invited rather than one the caller supplies.
  'POST /api/v1/team-invitations/register',
  // #803 — the contest templates, read by the public How to Play page. They are platform-seeded
  // product copy, identical for every viewer and tied to no league or user, so a visitor deciding
  // whether to sign up may read what contests PoolMaster runs. Their update stays root-admin only.
  'GET /api/v1/contest-config-templates',
  // The sport league list, read by How to Play to name each sport's leagues (the NFL, the PGA
  // TOUR). Platform reference data, identical for every viewer and tied to no league or user, as
  // the templates are. Reading one sport league, and every write, still need a session.
  'GET /api/v1/sport-leagues',
  // #971 — what each league plan allows, read by the public Plans page. Built from the plan
  // settings alone, identical for every viewer and tied to no league or user, so a visitor
  // comparing plans before signing up may read it. A league's own plan still needs a session.
  'GET /api/v1/plans',
  // #1007 — the event pages, read by the public event pages and How to Play's Coming up row.
  // Migration-seeded reference data with the next editions of public sport events, identical for
  // every viewer and tied to no league or user.
  'GET /api/v1/event-pages',
]);

const PUBLIC_ROUTE_PATTERNS = [
  /^GET \/api\/v1\/invitations\/[^/?#]+$/,
  // #217 — the team-owner invitation preview. Its own route description called it "the public
  // team-owner invitation flow before or after authentication", but it was never actually
  // exempted, so an invited stranger could not read it. Found while making the register route
  // public; the league invitation preview one line above was already handled this way.
  /^GET \/api\/v1\/team-invitations\/[^/?#]+$/,
  // #1007 — one event page, by its sport and page URL segments: public for the same reason as the list.
  /^GET \/api\/v1\/event-pages\/[^/?#]+\/[^/?#]+$/,
];

const PUBLIC_ROUTE_OPTIONAL_AUTH_PATTERNS = [
  /^POST \/api\/v1\/client-logs\/?$/,
];

/**
 * `METHOD /path`, with a trailing slash normalised away (#212).
 *
 * Fastify's `prefixTrailingSlash: 'both'` default serves a route registered at a prefix root
 * under two spellings — `/api/v1/client-logs` and `/api/v1/client-logs/` — and the generated
 * OpenAPI spec documents the second, so the SDK calls it. Matching the literal spelling exempted
 * only one of them, which meant the **documented** path of a deliberately public route answered
 * 401 to the unauthenticated callers it exists for.
 *
 * Normalising here fixes the class rather than the instance. The `/version` checks below used to
 * spell both forms out by hand, which is the same bug caught once and patched narrowly.
 */
function routeSignature(method: string, url: string): string {
  const path = url.split('?')[0] ?? url;
  const normalized = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return `${method.toUpperCase()} ${normalized}`;
}

function isPublicRoute(method: string, url: string): boolean {
  const signature = routeSignature(method, url);
  const path = signature.slice(signature.indexOf(' ') + 1);
  return path.startsWith('/health')
    || path === '/version'
    || path === '/api/v1/version'
    || PUBLIC_ROUTES.has(signature)
    || PUBLIC_ROUTE_PATTERNS.some((pattern) => pattern.test(signature));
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

/** Who an access token names: its subject, email and session. */
export type AccessTokenClaims = Omit<AuthUser, 'isRootAdmin'>;

/**
 * Verifies an access token and returns the user it names. Throws when it is invalid or expired,
 * or when it does not name a user (#153).
 *
 * `jwt.verify` returns `string | JwtPayload`, whose `sub` and `email` are optional. A
 * signature-valid token without them used to become an authenticated request with an `undefined`
 * user id, which Prisma reads as "omit this filter" — a widened query rather than an error. Every
 * caller turns the throw into a 401.
 *
 * The token's `isRootAdmin` claim is not read (#2407): root admin is read from the user row.
 */
export function verifyAccessToken(accessToken: string, jwtSecret: string): AccessTokenClaims {
  const payload = jwt.verify(accessToken, jwtSecret);
  if (typeof payload === 'string') {
    throw new Error('Access token payload is not an object');
  }
  const { sub, email, sid } = payload as JwtPayload & {
    email?: unknown;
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
    sessionId: typeof sid === 'string' ? sid : null,
  };
}

/**
 * The token's user with their root-admin flag read from their user row (A10, #2407), so a
 * demotion takes effect on the next request rather than when the access token expires. The read
 * is the request's memoised user read, shared with every later read of the same user.
 *
 * Null when the token names no user any more (the account was deleted while the token was still
 * valid): every caller answers that as an invalid token. An inactive account still passes, as it
 * signs in to reactivate or delete itself (A9).
 */
export async function withRootAdminFlag(claims: AccessTokenClaims, users: AuthUserReads): Promise<AuthUser | null> {
  const user = await users.findById(claims.userId);
  if (user === null) return null;
  return { ...claims, isRootAdmin: user.isRootAdmin === true };
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

function authGuardPlugin(fastify: FastifyInstance, opts: AuthGuardOptions): void {
  // pool-master-rop.76.1 — single bootstrap source, throws if unset.
  const jwtSecret = readJwtSecret();

  fastify.decorateRequest('authUser', undefined);
  fastify.decorate('authUserReads', opts.users);

  async function tryAttachOptionalAuthUser(request: FastifyRequest) {
    const accessToken = readRequestAccessToken(request);
    if (!accessToken) {
      return;
    }

    let claims: AccessTokenClaims;
    try {
      claims = verifyAccessToken(accessToken, jwtSecret);
    } catch {
      // Optional auth binding should never block a public route.
      return;
    }
    request.authUser = (await withRootAdminFlag(claims, opts.users)) ?? undefined;
  }

  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const signature = routeSignature(request.method, request.url);

    if (isPublicRoute(request.method, request.url)) {
      if (PUBLIC_ROUTE_OPTIONAL_AUTH_PATTERNS.some((pattern) => pattern.test(signature))) {
        await tryAttachOptionalAuthUser(request);
      }
      return;
    }

    const authHeader = request.headers.authorization;
    const accessToken = readRequestAccessToken(request);
    if (!accessToken) {
      return sendError(reply, 401, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    }

    let claims: AccessTokenClaims;
    try {
      claims = verifyAccessToken(accessToken, jwtSecret);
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

    const authUser = await withRootAdminFlag(claims, opts.users);
    if (authUser === null) {
      return sendError(reply, 401, 'AUTH_ACCESS_TOKEN_INVALID', 'Invalid or expired access token');
    }
    request.authUser = authUser;
  });
}

export const authGuard = fp(authGuardPlugin, {
  name: 'auth-guard',
  fastify: '5.x',
});

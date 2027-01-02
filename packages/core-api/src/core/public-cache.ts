/**
 * The public reads CloudFront and browsers may keep (#1181): a named list of anonymous GETs that
 * answer every visitor alike (the event pages, How to Play's templates and sport leagues, the
 * Plans page). A visitor with no session gets `public`, kept in the browser and at CloudFront for
 * `cache.public`'s times; every other GET, and these same reads when the request carries a session, must
 * be revalidated and are never stored by a shared cache.
 *
 * CloudFront keys these paths on the query string, the Authorization header and the access
 * cookie (infrastructure/terraform/cloudfront.tf), so every visitor without a session shares one
 * copy and a signed-in request never does. An admin save calls `CdnInvalidator` with the
 * `PublicReadPath` it changed, so its effect shows without waiting out CloudFront's time.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SystemTuning } from './config';
import { readAccessCookie } from './session-cookies';

/** How long a public answer is kept, as the system config says. */
export type PublicCacheLifetimes = SystemTuning['cache']['public'];

function secondsOf(ms: number): number {
  return Math.floor(ms / 1000);
}

/** The header of a public answer nothing is due to change. */
export function publicCacheControlOf({ sharedMs, browserMs, staleMs }: PublicCacheLifetimes): string {
  return `public, max-age=${secondsOf(browserMs)}, s-maxage=${secondsOf(sharedMs)}, stale-while-revalidate=${secondsOf(staleMs)}`;
}

/** Anything with user data, or a public read asked for with a session: revalidate, never shared. */
export const PRIVATE_CACHE_CONTROL = 'private, no-cache';

/**
 * The CloudFront path pattern of each public read, which is also what an admin save invalidates.
 * cloudfront.tf has one cache behavior per value, ahead of `/api/*`; a unit test holds them equal.
 */
export const PublicReadPath = {
  EVENT_PAGES: '/api/v1/event-pages*',
  SPORT_LEAGUES: '/api/v1/sport-leagues*',
  CONTEST_CONFIG_TEMPLATES: '/api/v1/contest-config-templates*',
  PLANS: '/api/v1/plans*',
} as const;
export type PublicReadPath = (typeof PublicReadPath)[keyof typeof PublicReadPath];

/** The routes, as registered, whose anonymous 200 answers are public. Each is also public in the auth guard. */
export const PUBLIC_CACHED_READS: ReadonlySet<string> = new Set([
  '/api/v1/event-pages',
  '/api/v1/event-pages/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment',
  '/api/v1/event-pages/:sportUrlSegment/:urlSegment',
  '/api/v1/event-pages/next',
  '/api/v1/event-pages/scoring-profiles',
  '/api/v1/sport-leagues',
  '/api/v1/contest-config-templates',
  '/api/v1/contest-config-templates/how-to-play',
  '/api/v1/contest-config-templates/contest-types',
  '/api/v1/contest-config-templates/choices',
  '/api/v1/plans',
]);

/** A route registered at its prefix root answers at `/x` and `/x/`; both are the one route. */
function withoutTrailingSlash(url: string): string {
  return url.length > 1 && url.endsWith('/') ? url.slice(0, -1) : url;
}

/** Whether the request carries a session: a Bearer or other Authorization header, or the access cookie. */
function hasSession(request: FastifyRequest): boolean {
  return request.headers.authorization !== undefined || readAccessCookie(request.headers.cookie) !== undefined;
}

const changesAt = new WeakMap<FastifyReply, Date>();

/**
 * Says this public answer shows as it does only until `at` (an event page's offer closes then),
 * so no copy of it is served past that moment. Null leaves the usual times.
 */
export function keepPublicUntil(reply: FastifyReply, at: Date | null): void {
  if (at === null) changesAt.delete(reply);
  else changesAt.set(reply, at);
}

/**
 * When a public read's answer is asked for again (#4401), given when it changes: the change itself
 * for a request with a session, whose answer is never a copy. For any other the earlier of the
 * change and the browser's lifetime from now: a shared copy can arrive long after it was answered,
 * and a wait counted from its arrival must not outlast the copy by more than that. Null stays null.
 * Every public read that carries a check-again time takes it from here, and gives `keepPublicUntil`
 * the same change.
 */
export function publicCheckAgainAt(request: FastifyRequest, changeAt: Date | null, now: Date, browserMs: number): Date | null {
  if (changeAt === null || hasSession(request)) return changeAt;
  return new Date(Math.min(changeAt.getTime(), now.getTime() + browserMs));
}

/** The public header for an answer that changes in `seconds`: no copy outlives it. */
function publicFor(seconds: number, lifetimes: PublicCacheLifetimes): string {
  if (seconds >= secondsOf(lifetimes.sharedMs) + secondsOf(lifetimes.staleMs)) return publicCacheControlOf(lifetimes);
  if (seconds <= 0) return PRIVATE_CACHE_CONTROL;
  return `public, max-age=${Math.min(secondsOf(lifetimes.browserMs), seconds)}, s-maxage=${seconds}`;
}

/** The Cache-Control a GET answer gets, as of `now`. */
export function cacheControlFor(request: FastifyRequest, reply: FastifyReply, now: Date, lifetimes: PublicCacheLifetimes): string {
  const route = request.routeOptions.url;
  const isPublicRead = route !== undefined && PUBLIC_CACHED_READS.has(withoutTrailingSlash(route));
  if (!isPublicRead || reply.statusCode !== 200 || hasSession(request)) {
    return PRIVATE_CACHE_CONTROL;
  }
  const at = changesAt.get(reply);
  return at === undefined
    ? publicCacheControlOf(lifetimes)
    : publicFor(Math.floor((at.getTime() - now.getTime()) / 1000), lifetimes);
}

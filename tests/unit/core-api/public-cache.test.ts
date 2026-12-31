import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { etagPlugin } from '../../../packages/core-api/src/plugins/etag-support';
import {
  PRIVATE_CACHE_CONTROL,
  PUBLIC_CACHE_CONTROL,
  PUBLIC_CACHED_READS,
  PublicReadPath,
  keepPublicUntil,
  readPublicReadCacheTtlMs,
} from '../../../packages/core-api/src/core/public-cache';
import { buildTestFastify } from '../../support/test-fastify';
import { AccessRole, PublicReason, type RouteAccess } from '../../../packages/core-api/src/plugins/route-access';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET } from '../../support/system-config';

// #1181 — which GET answers CloudFront and the browser may keep. Stand-in routes at the public
// reads' real addresses, behind the real auth guard and ETag plugin, as index.ts registers them.

const TERRAFORM = readFileSync(join(__dirname, '../../../infrastructure/terraform/cloudfront.tf'), 'utf8');

function accessToken(): string {
  return jwt.sign({ sub: 'user-1', email: 'user-1@example.test', isRootAdmin: false } satisfies jwt.JwtPayload, TEST_JWT_SECRET, { expiresIn: '15m' });
}

async function buildApp(): Promise<FastifyInstance> {
  const app = buildTestFastify();
  await app.register(etagPlugin, { now: () => new Date() });
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  // Each stand-in declares the access its real route does.
  const publicRoute = { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA } } as const;
  const prefixRoot = (prefix: string, options: { access: RouteAccess }) => (scope: FastifyInstance) => {
    scope.get('/', options, async () => ({ read: prefix }));
  };
  for (const prefix of ['/api/v1/sport-leagues', '/api/v1/contest-config-templates', '/api/v1/plans']) {
    await app.register(prefixRoot(prefix, publicRoute), { prefix });
  }
  await app.register(prefixRoot('/api/v1/leagues', { access: { roles: [AccessRole.SIGNED_IN] } }), { prefix: '/api/v1/leagues' });
  await app.register((scope) => {
    scope.get('/', publicRoute, async () => ({ eventPages: [] }));
    scope.get('/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', publicRoute, async () => ({ eventPage: {} }));
    scope.get<{ Params: { urlSegment: string } }>('/:sportUrlSegment/:urlSegment', publicRoute, async (request, reply) => {
      const { urlSegment } = request.params;
      if (urlSegment === 'missing') return reply.status(404).send({ code: 'EVENT_PAGE_NOT_FOUND' });
      // A page whose next offer closes this many seconds from now.
      const closesIn = { 'closes-in-2-minutes': 120, 'closes-in-20-minutes': 1200, 'closes-in-2-hours': 7200, 'closed-a-second-ago': -1 }[urlSegment];
      if (closesIn !== undefined) keepPublicUntil(reply, new Date(Date.now() + closesIn * 1000 + 500));
      return { urlSegment };
    });
  }, { prefix: '/api/v1/event-pages' });
  await app.ready();
  return app;
}

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
afterAll(() => app.close());

describe('Cache-Control on GET answers (#1181)', () => {
  it.each([
    '/api/v1/event-pages',
    '/api/v1/event-pages?sport=FOOTBALL',
    '/api/v1/event-pages/football/championship-weekend',
    '/api/v1/event-pages/football/nfl/championship-weekend',
    '/api/v1/sport-leagues',
    '/api/v1/sport-leagues/',
    '/api/v1/contest-config-templates?sportLeagueId=sl-1',
    '/api/v1/plans/',
  ])('gives a visitor with no session %s as public: 5 minutes in the browser, 1 hour at CloudFront', async (url) => {
    const response = await app.inject({ method: 'GET', url });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL);
    expect(PUBLIC_CACHE_CONTROL).toBe('public, max-age=300, s-maxage=3600, stale-while-revalidate=60');
  });

  it('keeps a public read private when it is asked for with the session cookie, so no shared cache stores a signed-in answer', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/sport-leagues', headers: { cookie: `poolmaster_access=${accessToken()}` } });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('keeps a public read private when it is asked for with an Authorization header', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/plans', headers: { authorization: `Bearer ${accessToken()}` } });

    expect(response.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('keeps a public read\'s 404 private, so an address that later gets a page is not cached as missing for an hour', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/event-pages/football/missing' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('gives a signed-in read of league data private, no-cache', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/leagues', headers: { authorization: `Bearer ${accessToken()}` } });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('keeps the public header on a 304 revalidation of a public read', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/v1/plans' });
    const etag = first.headers.etag as string;

    const revalidated = await app.inject({ method: 'GET', url: '/api/v1/plans', headers: { 'if-none-match': etag } });

    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL);
  });
});

describe('an event page is never kept past an offer\'s cutoff (#1181)', () => {
  it.each([
    ['closes-in-2-minutes', 'public, max-age=120, s-maxage=120'],
    ['closes-in-20-minutes', 'public, max-age=300, s-maxage=1200'],
    ['closes-in-2-hours', PUBLIC_CACHE_CONTROL],
    ['closed-a-second-ago', PRIVATE_CACHE_CONTROL],
  ])('a page that is %s gets %s, so neither CloudFront nor the browser shows a closed contest as open', async (urlSegment, expected) => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/event-pages/football/${urlSegment}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(expected);
  });
});

describe('the public read list stays in step with the auth guard and CloudFront (#1181)', () => {
  it('lists only routes the auth guard serves without a session', () => {
    // Each listed route answers 200 above with no session; a route the guard protects would be 401.
    expect([...PUBLIC_CACHED_READS].sort()).toEqual([
      '/api/v1/contest-config-templates',
      '/api/v1/contest-config-templates/choices',
      '/api/v1/contest-config-templates/contest-types',
      '/api/v1/contest-config-templates/how-to-play',
      '/api/v1/event-pages',
      '/api/v1/event-pages/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment',
      '/api/v1/event-pages/:sportUrlSegment/:urlSegment',
      '/api/v1/plans',
      '/api/v1/sport-leagues',
    ]);
  });

  it('puts every public read under a PublicReadPath, the pattern its admin saves invalidate', () => {
    const patterns = Object.values(PublicReadPath).map((pattern) => pattern.replace(/\*$/, ''));
    for (const route of PUBLIC_CACHED_READS) {
      expect(patterns.some((prefix) => route.startsWith(prefix))).toBe(true);
    }
  });

  it('gives CloudFront exactly one behavior per PublicReadPath, ahead of the uncached /api/* behavior', () => {
    const list = /public_api_paths = \[([^\]]*)\]/.exec(TERRAFORM)?.[1] ?? '';
    const terraformPaths = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

    expect(terraformPaths.sort()).toEqual(Object.values(PublicReadPath).sort());
    const webapp = TERRAFORM.slice(TERRAFORM.indexOf('resource "aws_cloudfront_distribution" "webapp"'));
    expect(webapp.indexOf('for_each = local.public_api_paths')).toBeGreaterThan(0);
    expect(webapp.indexOf('for_each = local.public_api_paths')).toBeLessThan(webapp.indexOf('path_pattern           = "/api/*"'));
  });

  it('keys CloudFront\'s copy on the Authorization header and the access cookie, so a session never shares one', () => {
    const policy = TERRAFORM.slice(TERRAFORM.indexOf('resource "aws_cloudfront_cache_policy" "public_api"'));
    const body = policy.slice(0, policy.indexOf('\n}\n'));

    expect(body).toContain('items = ["poolmaster_access"]');
    expect(body).toContain('items = ["Authorization"]');
    expect(body).toContain('max_ttl     = 3600');
  });
});

describe('PUBLIC_READ_CACHE_TTL_MS', () => {
  it('keeps a public read 30 seconds in each API task unless the environment says otherwise, and none at 0', () => {
    expect(readPublicReadCacheTtlMs({})).toBe(30_000);
    expect(readPublicReadCacheTtlMs({ PUBLIC_READ_CACHE_TTL_MS: '0' })).toBe(0);
    expect(() => readPublicReadCacheTtlMs({ PUBLIC_READ_CACHE_TTL_MS: 'soon' })).toThrow('PUBLIC_READ_CACHE_TTL_MS must be a whole number');
  });
});

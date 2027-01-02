import { type FastifyInstance, type RouteOptions } from 'fastify';
import jwt from 'jsonwebtoken';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { AccessRole, PublicReason, REQUEST_LIMIT_PROFILE, RequestLimitProfile, ScopeKind } from '../../../packages/core-api/src/plugins/route-access';
import { requestLimitPlugin } from '../../../packages/core-api/src/plugins/request-limit';
import { CodedError } from '@poolmaster/shared/domain';
import '@poolmaster/shared/dto/errors.dto';
import { schemaComponentsPlugin } from '../../../packages/core-api/src/plugins/schema-components';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET, TEST_TUNING, testSystemConfig } from '../../support/system-config';

// The one request limit (#3227): every route gets its role's limit profile as it is declared, counted
// per signed-in user for a session role and per address otherwise; a route may only tighten it. The
// numbers are the system config's, and the API document names the profile only (#4468).

const LIMITS = TEST_TUNING.requestLimits;
const limitOf = (role: AccessRole): string => String(LIMITS[REQUEST_LIMIT_PROFILE[role]].perMinute);

function bearer(userId: string, isRootAdmin = false): Record<string, string> {
  const token = jwt.sign({ sub: userId, email: `${userId}@example.test`, isRootAdmin } satisfies jwt.JwtPayload, TEST_JWT_SECRET, { expiresIn: '15m' });
  return { authorization: `Bearer ${token}` };
}

const errorEnvelope = { $ref: 'ErrorEnvelope#' };

type Documented = { description: string; response: Record<string, unknown>; 'x-rate-limit': { profile: string; per: string } };

async function buildApp(declare?: (app: FastifyInstance) => void, requestLimits = LIMITS): Promise<{ app: FastifyInstance; routes: Map<string, RouteOptions> }> {
  const app = buildTestFastify();
  const routes = new Map<string, RouteOptions>();
  // Registered first, so it sees each route as the limiter has left it.
  app.addHook('onRoute', (route) => { if (route.method !== 'HEAD') routes.set(route.url, route); });
  await app.register(schemaComponentsPlugin);
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(requestLimitPlugin, { requestLimits });
  const shared = { 200: { type: 'object' }, 401: errorEnvelope };
  app.get('/admin', { access: { roles: [AccessRole.ROOT_ADMIN] }, schema: { description: 'A read.', response: shared } }, async () => ({}));
  app.get('/tighter', { access: { roles: [AccessRole.SIGNED_IN], limit: RequestLimitProfile.MAIL_TRIGGER }, schema: { description: 'A retry.' } }, async () => ({}));
  app.get('/public', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA }, schema: { description: 'Anyone.', response: shared } }, async () => ({}));
  app.get('/signed-in', { access: { roles: [AccessRole.SIGNED_IN] } }, async () => ({}));
  declare?.(app);
  await app.ready();
  return { app, routes };
}

describe('requestLimitPlugin', () => {
  it('gives every route its role\'s limit and documents it, per user for a session role and per address otherwise', async () => {
    const { app, routes } = await buildApp();

    const admin = await app.inject({ method: 'GET', url: '/admin', headers: bearer('admin-1', true) });
    expect(admin.headers['x-ratelimit-limit']).toBe(limitOf(AccessRole.ROOT_ADMIN));
    const open = await app.inject({ method: 'GET', url: '/public' });
    expect(open.headers['x-ratelimit-limit']).toBe(limitOf(AccessRole.PUBLIC));
    const member = await app.inject({ method: 'GET', url: '/signed-in', headers: bearer('user-1') });
    expect(member.headers['x-ratelimit-limit']).toBe(limitOf(AccessRole.SIGNED_IN));

    const adminSchema = routes.get('/admin')?.schema as Documented;
    expect(adminSchema.description).toBe('A read. Who may call: ROOT_ADMIN. Requests from one signed-in user are limited by the `open` profile; over it the answer is 429 RATE_LIMITED with Retry-After.');
    expect(adminSchema.response[429]).toBeDefined();
    expect(adminSchema['x-rate-limit']).toEqual({ profile: RequestLimitProfile.OPEN, per: 'user' });
    expect((routes.get('/public')?.schema as Documented)['x-rate-limit']).toEqual({ profile: RequestLimitProfile.OPEN, per: 'address' });
    await app.close();
  });

  it('writes the same API document under every override, naming each profile and never its number', async () => {
    const overridden = testSystemConfig(Object.fromEntries(
      Object.values(RequestLimitProfile).map((profile) => [`SYSTEM_CONFIG_REQUEST_LIMITS_${profile.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}_PER_MINUTE`, '7']),
    )).tuning.requestLimits;
    const everyProfile = (app: FastifyInstance) => {
      for (const profile of Object.values(RequestLimitProfile)) {
        app.get(`/profile/${profile}`, { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA, ...(profile === RequestLimitProfile.MACHINE || profile === RequestLimitProfile.OPEN ? {} : { limit: profile }) }, schema: { description: profile } }, async () => ({}));
      }
    };
    const documents = await Promise.all([LIMITS, overridden].map(async (limits) => {
      const { app, routes } = await buildApp(everyProfile, limits);
      await app.close();
      return [...routes.values()].map((route) => route.schema as Documented);
    }));

    expect(overridden[RequestLimitProfile.OPEN].perMinute).toBe(7);
    expect(documents[1]).toEqual(documents[0]);
  });

  it('counts a session route per user: one user over a route\'s declared limit gets 429 RATE_LIMITED with Retry-After while another user at the same address is answered', async () => {
    const { app } = await buildApp();
    for (let index = 0; index < LIMITS[RequestLimitProfile.MAIL_TRIGGER].perMinute; index += 1) {
      expect((await app.inject({ method: 'GET', url: '/tighter', headers: bearer('user-1') })).statusCode).toBe(200);
    }

    const over = await app.inject({ method: 'GET', url: '/tighter', headers: bearer('user-1') });
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);

    const otherUser = await app.inject({ method: 'GET', url: '/tighter', headers: bearer('user-2') });
    expect(otherUser.statusCode).toBe(200);
    await app.close();
  });

  it('counts a request to a per-address route before its signature is checked or its body is read: refused ones past the limit answer 429 with no more checks', async () => {
    const perMinute = 3;
    const limits = Object.fromEntries(Object.values(RequestLimitProfile).map((profile) => [profile, { perMinute }])) as typeof LIMITS;
    const verify = jest.fn(() => Promise.reject(new CodedError('PROVIDER_WEBHOOK_UNVERIFIED', 'Not signed.')));
    const { app } = await buildApp((declare) => {
      declare.post('/deliveries', { access: { roles: [AccessRole.WEBHOOK_SIGNED], verify: { verify } } }, async () => ({}));
    }, limits);
    const deliver = (payload: string) => app.inject({ method: 'POST', url: '/deliveries', headers: { 'content-type': 'application/json' }, payload });

    const statuses = [await deliver('{}'), await deliver('{ not json'), await deliver('{}'), await deliver('{}'), await deliver('{ not json')].map((answer) => answer.statusCode);

    expect(statuses).toEqual([403, 400, 403, 429, 429]);
    expect(verify).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('takes the tightest of a route\'s roles', async () => {
    const accountScope = { kind: ScopeKind.ACCOUNT as const, authorize: async () => undefined };
    const { app, routes } = await buildApp((declare) => {
      declare.get('/account', { access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountScope }, schema: { description: 'Two roles.' } }, async () => ({}));
    });

    expect((routes.get('/account')?.schema as Documented)['x-rate-limit'].profile).toBe(RequestLimitProfile.MEMBER);
    await app.close();
  });

  it('refuses to start when a route names a profile looser than its role\'s', async () => {
    await expect(buildApp((app) => {
      app.get('/looser', { access: { roles: [AccessRole.SIGNED_IN], limit: RequestLimitProfile.OPEN } }, async () => ({}));
    })).rejects.toThrow('declares the open request limit, looser than its role\'s member');
  });
});

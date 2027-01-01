import { type FastifyInstance, type RouteOptions } from 'fastify';
import jwt from 'jsonwebtoken';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { AccessRole, PublicReason, REQUEST_LIMITS, ScopeKind } from '../../../packages/core-api/src/plugins/route-access';
import { requestLimitPlugin } from '../../../packages/core-api/src/plugins/request-limit';
import '@poolmaster/shared/dto/errors.dto';
import { schemaComponentsPlugin } from '../../../packages/core-api/src/plugins/schema-components';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET } from '../../support/system-config';

// The one request limit (#3227): every route gets its role's limit as it is declared, counted per
// signed-in user for a session role and per address otherwise; a route may only tighten it.

function bearer(userId: string, isRootAdmin = false): Record<string, string> {
  const token = jwt.sign({ sub: userId, email: `${userId}@example.test`, isRootAdmin } satisfies jwt.JwtPayload, TEST_JWT_SECRET, { expiresIn: '15m' });
  return { authorization: `Bearer ${token}` };
}

const errorEnvelope = { $ref: 'ErrorEnvelope#' };

type Documented = { description: string; response: Record<string, unknown>; 'x-rate-limit': { perMinute: number; per: string } };

async function buildApp(declare?: (app: FastifyInstance) => void): Promise<{ app: FastifyInstance; routes: Map<string, RouteOptions> }> {
  const app = buildTestFastify();
  const routes = new Map<string, RouteOptions>();
  // Registered first, so it sees each route as the limiter has left it.
  app.addHook('onRoute', (route) => { if (route.method !== 'HEAD') routes.set(route.url, route); });
  app.setErrorHandler(globalErrorHandler);
  await app.register(schemaComponentsPlugin);
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(requestLimitPlugin);
  const shared = { 200: { type: 'object' }, 401: errorEnvelope };
  app.get('/admin', { access: { roles: [AccessRole.ROOT_ADMIN] }, schema: { description: 'A read.', response: shared } }, async () => ({}));
  app.get('/tighter', { access: { roles: [AccessRole.SIGNED_IN], limit: { perMinute: 2 } }, schema: { description: 'A retry.' } }, async () => ({}));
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
    expect(admin.headers['x-ratelimit-limit']).toBe(String(REQUEST_LIMITS[AccessRole.ROOT_ADMIN].perMinute));
    const open = await app.inject({ method: 'GET', url: '/public' });
    expect(open.headers['x-ratelimit-limit']).toBe(String(REQUEST_LIMITS[AccessRole.PUBLIC].perMinute));
    const member = await app.inject({ method: 'GET', url: '/signed-in', headers: bearer('user-1') });
    expect(member.headers['x-ratelimit-limit']).toBe(String(REQUEST_LIMITS[AccessRole.SIGNED_IN].perMinute));

    const adminSchema = routes.get('/admin')?.schema as Documented;
    expect(adminSchema.description).toBe(`A read. Who may call: ROOT_ADMIN. More than ${String(REQUEST_LIMITS[AccessRole.ROOT_ADMIN].perMinute)} requests a minute from one signed-in user answer 429 RATE_LIMITED.`);
    expect(adminSchema.response[429]).toBeDefined();
    expect(adminSchema['x-rate-limit']).toEqual({ perMinute: REQUEST_LIMITS[AccessRole.ROOT_ADMIN].perMinute, per: 'user' });
    expect((routes.get('/public')?.schema as Documented)['x-rate-limit']).toEqual({ perMinute: REQUEST_LIMITS[AccessRole.PUBLIC].perMinute, per: 'address' });
    await app.close();
  });

  it('counts a session route per user: one user over a route\'s declared limit gets 429 RATE_LIMITED with Retry-After while another user at the same address is answered', async () => {
    const { app } = await buildApp();
    for (let index = 0; index < 2; index += 1) {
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

  it('takes the tightest of a route\'s roles', async () => {
    const accountScope = { kind: ScopeKind.ACCOUNT as const, authorize: async () => undefined };
    const { app, routes } = await buildApp((declare) => {
      declare.get('/account', { access: { roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN], scope: accountScope }, schema: { description: 'Two roles.' } }, async () => ({}));
    });

    expect((routes.get('/account')?.schema as Documented)['x-rate-limit'].perMinute)
      .toBe(Math.min(REQUEST_LIMITS[AccessRole.ACCOUNT_OWNER].perMinute, REQUEST_LIMITS[AccessRole.ROOT_ADMIN].perMinute));
    await app.close();
  });

  it('refuses to start when a route declares a limit looser than its role\'s', async () => {
    const looser = REQUEST_LIMITS[AccessRole.SIGNED_IN].perMinute + 1;
    await expect(buildApp((app) => {
      app.get('/looser', { access: { roles: [AccessRole.SIGNED_IN], limit: { perMinute: looser } } }, async () => ({}));
    })).rejects.toThrow(/looser than its role/);
  });
});

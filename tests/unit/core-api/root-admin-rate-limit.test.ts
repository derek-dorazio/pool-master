import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import jwt from 'jsonwebtoken';
import { FASTIFY_AJV_OPTIONS } from '../../../packages/core-api/src/plugins/string-transforms';
import { requireRootAdmin, restrictToRootAdmin } from '../../../packages/core-api/src/core/root-admin-guard';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { rootAdminRateLimitPlugin } from '../../../packages/core-api/src/plugins/root-admin-rate-limit';
import '@poolmaster/shared/dto/errors.dto';
import { schemaComponentsPlugin } from '../../../packages/core-api/src/plugins/schema-components';

const JWT_SECRET = 'poolmaster-dev-secret-change-in-production';
process.env.JWT_SECRET = JWT_SECRET;

// The one root admin rate limit (#1834, #1858) marks a route as it is declared: one guarded by
// requireRootAdmin, on the route or through its module, gets the limit and a documented 429; any
// other route is left alone, and a route's own tighter limit stands.

function bearer(): Record<string, string> {
  const token = jwt.sign({ sub: 'user-1', email: 'user-1@example.test', isRootAdmin: true } satisfies jwt.JwtPayload, JWT_SECRET, { expiresIn: '15m' });
  return { authorization: `Bearer ${token}` };
}

const errorEnvelope = { $ref: 'ErrorEnvelope#' };
/** The root admin routes' own limit, as the plugin documents it (`docs/DOMAIN-OPERATIONS.md` A10). */
const LIMIT = '600';

async function buildApp(): Promise<{ app: FastifyInstance; routes: Map<string, RouteOptions> }> {
  const app = Fastify({ logger: false, ajv: FASTIFY_AJV_OPTIONS });
  const routes = new Map<string, RouteOptions>();
  // Registered first, so it sees each route as the limiter has left it.
  app.addHook('onRoute', (route) => { if (route.method !== 'HEAD') routes.set(route.url, route); });
  app.setErrorHandler(globalErrorHandler);
  await app.register(schemaComponentsPlugin);
  await app.register(authGuard);
  await app.register(rootAdminRateLimitPlugin);
  const shared = { 200: { type: 'object' }, 401: errorEnvelope };
  app.get('/guarded', { onRequest: requireRootAdmin, schema: { description: 'A read.', response: shared } }, async () => ({}));
  app.get('/guarded-in-list', { onRequest: [requireRootAdmin], schema: { response: shared } }, async () => ({}));
  app.get('/tighter', { onRequest: requireRootAdmin, config: { rateLimit: { max: 2, timeWindow: 60_000 } }, schema: { description: 'A retry.' } }, async () => ({}));
  app.get('/no-schema', { onRequest: requireRootAdmin }, async () => ({}));
  app.get('/public', { schema: { description: 'Anyone.', response: shared } }, async () => ({}));
  await app.register(async (module) => {
    restrictToRootAdmin(module);
    module.get('/whole-module', async () => ({}));
  });
  await app.ready();
  return { app, routes };
}

describe('rootAdminRateLimitPlugin', () => {
  it('limits a route its own requireRootAdmin guards, as a hook or in a list, and documents the 429 without touching a shared response map', async () => {
    const { app, routes } = await buildApp();
    const guarded = await app.inject({ method: 'GET', url: '/guarded', headers: bearer() });
    expect(guarded.headers['x-ratelimit-limit']).toBe(LIMIT);
    const inList = await app.inject({ method: 'GET', url: '/guarded-in-list', headers: bearer() });
    expect(inList.headers['x-ratelimit-limit']).toBe(LIMIT);

    const schema = routes.get('/guarded')?.schema as { description: string; response: Record<string, unknown> };
    expect(schema.description).toBe(`A read. More than ${LIMIT} requests a minute from one address answer 429 ROOT_ADMIN_RATE_LIMITED.`);
    expect(schema.response[429]).toBeDefined();
    expect((routes.get('/public')?.schema as { response: Record<string, unknown> }).response[429]).toBeUndefined();
    await app.close();
  });

  it('limits every route of a module restricted to root admins', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/whole-module', headers: bearer() });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-ratelimit-limit']).toBe(LIMIT);
    await app.close();
  });

  it('keeps a route\'s own tighter limit, then answers 429 ROOT_ADMIN_RATE_LIMITED', async () => {
    const { app, routes } = await buildApp();
    for (let index = 0; index < 2; index += 1) {
      expect((await app.inject({ method: 'GET', url: '/tighter', headers: bearer() })).statusCode).toBe(200);
    }
    const over = await app.inject({ method: 'GET', url: '/tighter', headers: bearer() });
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ error: { code: 'ROOT_ADMIN_RATE_LIMITED' } });
    // No response map to add the 429 to; the sentence names the route's own limit.
    expect((routes.get('/tighter')?.schema as { description: string }).description).toContain('More than 2 requests a minute');
    await app.close();
  });

  it('limits a guarded route with no schema, and leaves a route nobody guards unlimited', async () => {
    const { app } = await buildApp();
    const bare = await app.inject({ method: 'GET', url: '/no-schema', headers: bearer() });
    expect(bare.headers['x-ratelimit-limit']).toBe(LIMIT);
    const open = await app.inject({ method: 'GET', url: '/public', headers: bearer() });
    expect(open.statusCode).toBe(200);
    expect(open.headers['x-ratelimit-limit']).toBeUndefined();
    await app.close();
  });
});

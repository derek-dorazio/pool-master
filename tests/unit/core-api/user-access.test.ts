import jwt from 'jsonwebtoken';
import type { FastifyInstance } from 'fastify';
import { AccessRole, PublicReason } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { accountInPath } from '../../../packages/core-api/src/modules/users/user-access';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET } from '../../support/system-config';

const SELF_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

function bearer(userId: string, isRootAdmin = false): Record<string, string> {
  return { authorization: `Bearer ${jwt.sign({ sub: userId, email: `${userId}@example.test`, isRootAdmin } satisfies jwt.JwtPayload, TEST_JWT_SECRET, { expiresIn: '15m' })}` };
}

/** The three ways an account route declares its roles (#2825, #3161), as the users module does. */
const ROUTES = {
  read: { method: 'GET', url: '/users/:userId/read', roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN] },
  write: { method: 'PUT', url: '/users/:userId/write', roles: [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN] },
  own: { method: 'POST', url: '/users/:userId/own', roles: [AccessRole.ACCOUNT_OWNER] },
} as const;
type RouteName = keyof typeof ROUTES;
const NAMES = Object.keys(ROUTES) as RouteName[];

// #2825 — who may reach one user account (A6), declared on each `/users/:userId` route.
async function buildApp(): Promise<FastifyInstance> {
  const app = buildTestFastify();
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  for (const { method, url, roles } of Object.values(ROUTES)) {
    app.route({ method, url, access: { roles, scope: accountInPath }, handler: async () => ({ reached: true }) });
  }
  // A route the guard lets through with no session, which asks the scope itself, so its own 401 answers.
  app.get('/open/:userId', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA } }, async (request, reply) => {
    await accountInPath.authorize([AccessRole.ACCOUNT_OWNER], request, reply);
    return reply.sent ? reply : { reached: true };
  });
  // A wiring mistake: the account scope on a route whose path names no account.
  app.get('/misrouted', { access: { roles: [AccessRole.ACCOUNT_OWNER], scope: accountInPath } }, async () => ({ reached: true }));
  await app.ready();
  return app;
}

function inject(name: RouteName, userId: string, headers: Record<string, string>) {
  const { method, url } = ROUTES[name];
  return app.inject({ method, url: url.replace(':userId', userId), headers });
}

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
afterAll(() => app.close());

describe('the account scope', () => {
  it.each(NAMES)('lets a user reach their own account, by id or as me, on the %s route', async (name) => {
    for (const userId of [SELF_ID, 'me']) {
      const response = await inject(name, userId, bearer(SELF_ID));
      expect([response.statusCode, response.json()]).toEqual([200, { reached: true }]);
    }
  });

  it.each([
    ['read', 'USER_READ_FORBIDDEN'],
    ['write', 'USER_WRITE_FORBIDDEN'],
    ['own', 'USER_WRITE_FORBIDDEN'],
  ] as const)('refuses another user on the %s route with 403 %s, before the handler runs', async (name, code) => {
    const response = await inject(name, OTHER_ID, bearer(SELF_ID));

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code } });
  });

  it.each([
    ['read', 200],
    ['write', 200],
    ['own', 403],
  ] as const)('answers a root admin on another account\'s %s route with %i: reads and writes yes, the account owner\'s own acts no', async (name, status) => {
    const response = await inject(name, OTHER_ID, bearer(SELF_ID, true));

    expect(response.statusCode).toBe(status);
  });

  it('fails a route that declares the account scope without a :userId with a 500, never reaching the handler', async () => {
    const response = await app.inject({ method: 'GET', url: '/misrouted', headers: bearer(SELF_ID) });

    expect(response.statusCode).toBe(500);
  });

  it.each([`/users/${SELF_ID}/read`, `/open/${SELF_ID}`])('refuses a caller with no session at %s with 401 AUTH_SESSION_REQUIRED, the scope too when the guard lets one through', async (url) => {
    const response = await app.inject({ method: 'GET', url });

    expect([response.statusCode, response.json()]).toMatchObject([401, { error: { code: 'AUTH_SESSION_REQUIRED' } }]);
  });
});

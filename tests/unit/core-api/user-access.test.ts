import jwt from 'jsonwebtoken';
import type { FastifyInstance } from 'fastify';
import { RouteAccess } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import {
  requireUserAccess,
  UserAccess,
} from '../../../packages/core-api/src/modules/users/user-access';
import { buildTestFastify } from '../../support/test-fastify';

const JWT_SECRET = 'poolmaster-dev-secret-change-in-production';
process.env.JWT_SECRET = JWT_SECRET;

const SELF_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

function bearer(userId: string, isRootAdmin = false): Record<string, string> {
  return { authorization: `Bearer ${jwt.sign({ sub: userId, email: `${userId}@example.test`, isRootAdmin } satisfies jwt.JwtPayload, JWT_SECRET, { expiresIn: '15m' })}` };
}

// #2825 — who may reach one user account (A6), declared on each `/users/:userId` route.
async function buildApp(): Promise<FastifyInstance> {
  const app = buildTestFastify();
  await app.register(authGuard);
  for (const access of Object.values(UserAccess)) {
    app.get(`/users/:userId/${access}`, { preHandler: requireUserAccess(access) }, async () => ({ reached: true }));
  }
  // A route the guard lets through with no session, so the gate's own 401 answers.
  app.get('/open/:userId', { config: { access: RouteAccess.PUBLIC }, preHandler: requireUserAccess(UserAccess.READ) }, async () => ({ reached: true }));
  // A wiring mistake: the gate on a route whose path names no account.
  app.get('/misrouted', { preHandler: requireUserAccess(UserAccess.READ) }, async () => ({ reached: true }));
  await app.ready();
  return app;
}

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
afterAll(() => app.close());

describe('requireUserAccess', () => {
  it.each(Object.values(UserAccess))('lets a user reach their own account, by id or as me, for %s', async (access) => {
    for (const userId of [SELF_ID, 'me']) {
      const response = await app.inject({ method: 'GET', url: `/users/${userId}/${access}`, headers: bearer(SELF_ID) });
      expect([response.statusCode, response.json()]).toEqual([200, { reached: true }]);
    }
  });

  it.each([
    [UserAccess.READ, 'USER_READ_FORBIDDEN'],
    [UserAccess.WRITE, 'USER_WRITE_FORBIDDEN'],
    [UserAccess.OWN_ACCOUNT, 'USER_WRITE_FORBIDDEN'],
  ] as const)('refuses another user %s access to an account with 403 %s, before the handler runs', async (access, code) => {
    const response = await app.inject({ method: 'GET', url: `/users/${OTHER_ID}/${access}`, headers: bearer(SELF_ID) });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code } });
  });

  it.each([
    [UserAccess.READ, 200],
    [UserAccess.WRITE, 200],
    [UserAccess.OWN_ACCOUNT, 403],
  ] as const)('answers a root admin asking for %s access to another account with %i: reads and writes yes, the account owner\'s own acts no', async (access, status) => {
    const response = await app.inject({ method: 'GET', url: `/users/${OTHER_ID}/${access}`, headers: bearer(SELF_ID, true) });

    expect(response.statusCode).toBe(status);
  });

  it('fails a route that mounts the gate without a :userId with a 500, never reaching the handler', async () => {
    const response = await app.inject({ method: 'GET', url: '/misrouted', headers: bearer(SELF_ID) });

    expect(response.statusCode).toBe(500);
  });

  it.each([`/users/${SELF_ID}/${UserAccess.READ}`, `/open/${SELF_ID}`])('refuses a caller with no session at %s with 401 AUTH_SESSION_REQUIRED, the gate too when the guard lets one through', async (url) => {
    const response = await app.inject({ method: 'GET', url });

    expect([response.statusCode, response.json()]).toMatchObject([401, { error: { code: 'AUTH_SESSION_REQUIRED' } }]);
  });
});

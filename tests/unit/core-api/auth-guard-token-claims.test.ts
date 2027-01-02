import jwt from 'jsonwebtoken';
import { AccessRole, PublicReason } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard, requireAuthUser } from '../../../packages/core-api/src/plugins/auth-guard';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL, TEST_JWT_SECRET } from '../../support/system-config';

// #153 — a signature-valid token is not enough: the user it names must be readable from it.
// The guard used to cast the payload to `{ sub: string; email: string }` without checking, so a
// token missing `sub` produced an authenticated request whose user id was `undefined`, which
// Prisma reads as "omit this filter". These cases pin the 401 that must happen instead.

function bearer(payload: object): Record<string, string> {
  return { authorization: `Bearer ${jwt.sign(payload, TEST_JWT_SECRET, { expiresIn: '15m' })}` };
}

async function buildApp() {
  const app = buildTestFastify();
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  app.get('/whoami', { access: { roles: [AccessRole.SIGNED_IN] } }, async (request) => ({ userId: requireAuthUser(request).userId }));
  // A route the guard skips, so the handler runs with no user: the case `requireAuthUser` covers.
  app.get('/health/whoami', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA } }, async (request) => ({ userId: requireAuthUser(request).userId }));
  await app.ready();
  return app;
}

describe('auth guard token claims (#153)', () => {
  it('signs in a token carrying sub and email, and the handler reads that user', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/whoami', headers: bearer({ sub: 'user-1', email: 'u@example.test' }) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: 'user-1' });
    await app.close();
  });

  it('refuses a signature-valid token with no sub with 401, never reaching the handler', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/whoami', headers: bearer({ email: 'u@example.test' }) });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'AUTH_ACCESS_TOKEN_INVALID' } });
    await app.close();
  });

  it('refuses a token signed with the right secret under another algorithm with 401, as no token the app issues is', async () => {
    const app = await buildApp();
    const token = jwt.sign({ sub: 'user-1', email: 'u@example.test' }, TEST_JWT_SECRET, { expiresIn: '15m', algorithm: 'HS512' });
    const response = await app.inject({ method: 'GET', url: '/whoami', headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'AUTH_ACCESS_TOKEN_INVALID' } });
    await app.close();
  });

  it('refuses a signature-valid token with an empty sub with 401', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/whoami', headers: bearer({ sub: '', email: 'u@example.test' }) });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('refuses a signature-valid token with no email with 401', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/whoami', headers: bearer({ sub: 'user-1' }) });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'AUTH_ACCESS_TOKEN_INVALID' } });
    await app.close();
  });

  it('answers 401 AUTH_SESSION_REQUIRED, not a 500, when a handler requires a user the request does not have', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/health/whoami' });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'AUTH_SESSION_REQUIRED' } });
    await app.close();
  });

  it('answers an unknown path 401 without a session and 404 with one, telling a stranger nothing about which paths exist', async () => {
    const app = await buildApp();
    const anonymous = await app.inject({ method: 'GET', url: '/no-such-route' });
    const signedIn = await app.inject({ method: 'GET', url: '/no-such-route', headers: bearer({ sub: 'user-1', email: 'u@example.test' }) });
    expect(anonymous.statusCode).toBe(401);
    expect(signedIn.statusCode).toBe(404);
    await app.close();
  });
});

import {
  createLeague,
  getUser,
  logoutUser,
  refreshToken,
} from '@poolmaster/contract/sdk';
import { randomUUID } from 'node:crypto';
import { buildRegisteredUser } from './builders';
import {
  cleanupFunctionalData,
  createCookieSessionClient,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
  refreshCookieOf,
} from './setup';
import { hashRefreshToken } from '../../packages/core-api/src/modules/auth/refresh-token-hash';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Auth', () => {
  it('register -> login -> fetch profile succeeds through the SDK', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Auth Pilot User',
    });

    expect(user.registration.user.email).toBe(user.email);
    expect(user.registration.user.username).toBe(user.username);
    expect(user.login.user.id).toBe(user.userId);
    expect(user.registration.tokens.accessToken).toBeTruthy();
    expect(user.refreshToken).toBeTruthy();
    expect(user.login.tokens).not.toHaveProperty('refreshToken');

    const { data: currentUser } = await getUser({
      client: user.client,
      path: { userId: 'me' },
    });

    expect(currentUser).toBeDefined();
    expect(currentUser.user.id).toBe(user.userId);
    expect(currentUser.user.email).toBe(user.email);
    expect(currentUser.user.username).toBe(user.username);
    expect(currentUser.user.firstName).toBe(user.firstName);
    expect(currentUser.user.lastName).toBe(user.lastName);
  });

  it('supports cookie-session auth for reads and refresh rotation through the SDK', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Cookie Session User',
    });
    const prisma = getFunctionalPrisma();

    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });
    const originalRefreshToken = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(user.refreshToken) },
      select: {
        sessionId: true,
        revokedAt: true,
      },
    });

    const currentUser = await getUser({
      client: cookieClient,
      path: { userId: 'me' },
    });

    expect(currentUser.data.user.id).toBe(user.userId);
    expect(currentUser.data.user.email).toBe(user.email);
    expect(currentUser.data.user.username).toBe(user.username);

    const refreshResponse = await refreshToken({
      client: cookieClient,
    });

    expect(refreshResponse.data).toBeDefined();
    expect(refreshResponse.data.accessToken).toBeTruthy();
    expect(refreshResponse.data).not.toHaveProperty('refreshToken');
    expect(refreshResponse.data.csrfToken).toBeTruthy();
    // #206 — no session id in the response body. Continuity across rotation is asserted
    // below against refresh_tokens.session_id, which is the authoritative record.
    const rotatedCookie = refreshCookieOf(refreshResponse.response);
    expect(rotatedCookie).not.toBe(user.refreshToken);

    const rotatedOriginalRefreshToken = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(user.refreshToken) },
      select: {
        sessionId: true,
        revokedAt: true,
      },
    });
    const rotatedRefreshToken = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(rotatedCookie) },
      select: {
        sessionId: true,
        revokedAt: true,
      },
    });

    expect(originalRefreshToken.sessionId).toBeTruthy();
    expect(rotatedOriginalRefreshToken.sessionId).toBe(originalRefreshToken.sessionId);
    expect(rotatedOriginalRefreshToken.revokedAt).toBeTruthy();
    expect(rotatedRefreshToken.sessionId).toBe(originalRefreshToken.sessionId);
    expect(rotatedRefreshToken.revokedAt).toBeNull();
  });

  it('requires a matching CSRF header for cookie-session state-changing requests', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Cookie CSRF User',
    });

    const cookieClientWithoutCsrf = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken }, {
      includeCsrfHeader: false,
    });

    const forbiddenCreate = await createLeague({
      throwOnError: false,
      client: cookieClientWithoutCsrf,
      body: {
        name: 'Cookie Session League',
        leagueCode: `COOKIE${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`,
      },
    });

    expectFunctionalError(forbiddenCreate, {
      status: 403,
      code: 'AUTH_CSRF_INVALID',
    });

    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });
    const successfulCreate = await createLeague({
      client: cookieClient,
      body: {
        name: 'Cookie Session League',
        leagueCode: `COOKIE${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`,
      },
    });

    expect(successfulCreate.data.league.id).toBeTruthy();
  });

  it('revokes the refresh token on logout and rejects subsequent refresh attempts', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Logout Session User',
    });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });

    const logoutResponse = await logoutUser({
      client: cookieClient,
    });

    expect(logoutResponse.data.success).toBe(true);

    const refreshResponse = await refreshToken({
      throwOnError: false,
      client: cookieClient,
    });

    expectFunctionalError(refreshResponse, {
      status: 401,
      code: 'INVALID_REFRESH_TOKEN',
    });
  });

  it('rejects refresh without a body token or cookie session and treats logout without a refresh token as success', async () => {
    const anonymousClient = getSdkClient();

    const refreshResponse = await refreshToken({
      throwOnError: false,
      client: anonymousClient,
    });

    expectFunctionalError(refreshResponse, {
      status: 401,
      code: 'INVALID_REFRESH_TOKEN',
    });

    const logoutResponse = await logoutUser({
      client: anonymousClient,
    });

    expect(logoutResponse.data.success).toBe(true);
  });
});

/**
 * Accounts and sign-in through the real routes, the real auth guard and Postgres.
 *
 * Each case drives the HTTP surface a browser or the SDK uses — register, login, refresh,
 * logout, and the `/users/:userId` operations — and then checks what the database holds,
 * because a session is only as revoked as its refresh-token row.
 *
 * Cookie sessions are exercised with the cookies the API itself set, so the CSRF check and the
 * cookie parsing are the production ones.
 */
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { PasswordResetLinkOutcome } from '@poolmaster/shared/domain';
import type { AuthResponse, ErrorEnvelope, UserResponse } from '@poolmaster/shared/dto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { zUserDeletionResponse } from '@poolmaster/contract/sdk/schemas';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { whileTableRefuses } from '../refused-writes';
import { recordStatements } from '../statement-log';
import { expectDefined } from '../../support/expect-defined';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const PASSWORD = 'CorrectHorse9';

/** A fresh identity each call, inside the integration email domain cleanup removes. */
function newIdentity() {
  const tag = randomUUID().slice(0, 8);
  return { username: `acct-${tag}`, email: `acct-${tag}@integration.test` };
}

async function register(identity = newIdentity(), password = PASSWORD) {
  const response = await getApp().inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { ...identity, password, firstName: 'Ada', lastName: 'Account' },
  });
  return { response, identity, password };
}

/** The profile a registered account already has, for a save that changes one more field. */
function profileOf(session: { identity: { email: string } }) {
  return { email: session.identity.email, firstName: 'Ada', lastName: 'Account' };
}

async function login(identifier: string, password = PASSWORD) {
  return getApp().inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { identifier, password },
  });
}

/** The session cookies core-api sets; any one may be absent from a given response. */
type SessionCookies = {
  poolmaster_access?: string;
  poolmaster_refresh?: string;
  poolmaster_csrf?: string;
};

/** `name=value` pairs from the response's Set-Cookie headers, as a browser would send them back. */
function cookiesFrom(response: LightMyRequestResponse): SessionCookies {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

function cookieHeader(cookies: SessionCookies): string {
  return Object.entries<string | undefined>(cookies)
    .flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]))
    .join('; ');
}

/** Signs in and returns everything a browser would hold afterwards. */
async function signedIn() {
  const { response, identity } = await register();
  expect(response.statusCode).toBe(201);
  const body = response.json<AuthResponse>();
  const cookies = cookiesFrom(response);
  return {
    identity,
    userId: body.user.id,
    accessToken: body.tokens.accessToken,
    refreshToken: expectDefined(cookies.poolmaster_refresh),
    cookies,
    bearer: { authorization: `Bearer ${body.tokens.accessToken}` },
    /** A cookie session's headers for a state-changing request, CSRF header included. */
    cookieSession: {
      cookie: cookieHeader(cookies),
      'x-csrf-token': cookies.poolmaster_csrf ?? '',
    },
  };
}

async function liveRefreshTokens(userId: string): Promise<number> {
  return getPrisma().refreshToken.count({ where: { userId, revokedAt: null } });
}

function errorCode(response: LightMyRequestResponse): string {
  return response.json<{ error: { code: string } }>().error.code;
}

/** The request field the refusal says it is about. */
function refusedField(response: LightMyRequestResponse): string | undefined {
  return response.json<{ error: { details?: { field?: string } } }>().error.details?.field;
}

describe('registration', () => {
  it('creates the account with a lowercased email and username, and starts a cookie session', async () => {
    const tag = randomUUID().slice(0, 8);
    const { response } = await register({ username: `Mixed-${tag}`, email: `Mixed-${tag}@Integration.Test` });

    expect(response.statusCode).toBe(201);
    const body = response.json<AuthResponse>();
    expect(body.user.username).toBe(`mixed-${tag}`);
    expect(body.user.email).toBe(`mixed-${tag}@integration.test`);
    expect(body.user.isRootAdmin).toBe(false);
    expect(Object.keys(cookiesFrom(response)).sort()).toEqual(['poolmaster_access', 'poolmaster_csrf', 'poolmaster_refresh']);
    expect(await liveRefreshTokens(body.user.id)).toBe(1);
  });

  it('refuses an email already in use, whatever its case, with 409 ACCOUNT_EMAIL_TAKEN', async () => {
    const first = await register();
    const second = await register({ username: newIdentity().username, email: first.identity.email.toUpperCase() });

    expect(second.response.statusCode).toBe(409);
    expect(errorCode(second.response)).toBe('ACCOUNT_EMAIL_TAKEN');
    expect(refusedField(second.response)).toBe('email');
  });

  it('refuses a username already in use with 409 ACCOUNT_USERNAME_TAKEN', async () => {
    const first = await register();
    const second = await register({ username: first.identity.username, email: newIdentity().email });

    expect(second.response.statusCode).toBe(409);
    expect(errorCode(second.response)).toBe('ACCOUNT_USERNAME_TAKEN');
    expect(refusedField(second.response)).toBe('username');
  });

  it('refuses a username equal to another account\'s email, since sign-in accepts either', async () => {
    const first = await register();
    const second = await register({ username: first.identity.email, email: newIdentity().email });

    expect(second.response.statusCode).toBe(409);
    expect(errorCode(second.response)).toBe('ACCOUNT_USERNAME_TAKEN');
    expect(refusedField(second.response)).toBe('username');
  });

  it('keeps the time zone and locale the signup form read from the browser, and refuses an unknown zone before creating anything', async () => {
    const kept = newIdentity();
    const refused = newIdentity();

    const created = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { ...kept, password: PASSWORD, firstName: 'Ada', lastName: 'Account', timezone: 'America/Denver', locale: 'en-CA' },
    });
    const unknown = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { ...refused, password: PASSWORD, firstName: 'Ada', lastName: 'Account', timezone: 'Mars/Olympus' },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json<AuthResponse>().user).toMatchObject({ timezone: 'America/Denver', locale: 'en-CA' });
    expect(unknown.statusCode).toBe(422);
    expect(errorCode(unknown)).toBe('TIME_ZONE_UNKNOWN');
    expect(refusedFieldOf(unknown.json<ErrorEnvelope>().error)).toBe('timezone');
    expect(await getPrisma().user.count({ where: { email: refused.email } })).toBe(0);
  });

  it('rejects a password shorter than eight characters with 400 before creating anything', async () => {
    const identity = newIdentity();
    const { response } = await register(identity, 'short');

    expect(response.statusCode).toBe(400);
    expect(await getPrisma().user.count({ where: { email: identity.email } })).toBe(0);
  });
});

describe('login', () => {
  it('accepts the email or the username in any case and issues a new session each time', async () => {
    const { identity, userId } = await signedIn();

    const byEmail = await login(identity.email.toUpperCase());
    const byUsername = await login(` ${identity.username.toUpperCase()} `);

    expect(byEmail.statusCode).toBe(200);
    expect(byUsername.statusCode).toBe(200);
    expect(byUsername.json<AuthResponse>().user.id).toBe(userId);
    expect(await liveRefreshTokens(userId)).toBe(3);
  });

  it("signs in the account whose EMAIL the identifier is, when another account has it as its username", async () => {
    // Email and username are unique per column, so both can hold one string. The username
    // holder's row is written first, so Postgres returns it first for the OR lookup. Both
    // accounts have the same password, so only the account chosen tells them apart.
    const usernameHolder = await signedIn();
    const emailHolder = await signedIn();
    const shared = newIdentity().email;
    await getPrisma().user.update({ where: { id: usernameHolder.userId }, data: { username: shared } });
    await getPrisma().user.update({ where: { id: emailHolder.userId }, data: { email: shared } });

    const response = await login(shared);

    expect(response.statusCode).toBe(200);
    expect(response.json<AuthResponse>().user.id).toBe(emailHolder.userId);
  });

  it('answers a wrong password and an unknown account with the same 401, so neither reveals the other', async () => {
    const { identity } = await signedIn();

    const wrongPassword = await login(identity.email, 'NotThePassword1');
    const unknown = await login(`nobody-${randomUUID()}@integration.test`);

    expect(wrongPassword.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknown.json());
    expect(errorCode(unknown)).toBe('INVALID_CREDENTIALS');
  });
});

describe('refresh and logout', () => {
  it('rotates the refresh cookie: the new one works, the old one is refused, and the session id is kept', async () => {
    const session = await signedIn();

    const rotated = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: cookieHeader(session.cookies) },
    });
    expect(rotated.statusCode).toBe(200);
    const nextRefresh = cookiesFrom(rotated).poolmaster_refresh;
    expect(nextRefresh).toBeDefined();
    expect(nextRefresh).not.toBe(session.refreshToken);

    const replayed = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });
    expect(replayed.statusCode).toBe(401);
    expect(errorCode(replayed)).toBe('INVALID_REFRESH_TOKEN');

    const rows = await getPrisma().refreshToken.findMany({ where: { userId: session.userId } });
    expect(new Set(rows.map((row) => row.sessionId)).size).toBe(1);
    expect(rows.filter((row) => row.revokedAt === null).map((row) => row.tokenHash)).toEqual([hashRefreshToken(nextRefresh ?? '')]);
  });

  it('refuses an expired refresh token with 401', async () => {
    const session = await signedIn();
    await getPrisma().refreshToken.update({
      where: { tokenHash: hashRefreshToken(session.refreshToken) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('INVALID_REFRESH_TOKEN');
  });

  it('refreshes the session of an inactive account, which stays signed in so it can reactivate', async () => {
    const session = await signedIn();
    await getPrisma().user.update({ where: { id: session.userId }, data: { status: 'INACTIVE' } });

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });

    expect(response.statusCode).toBe(200);
  });

  it('logs out by revoking the cookie session\'s refresh token and clearing all three cookies', async () => {
    const session = await signedIn();

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: cookieHeader(session.cookies) },
    });

    expect(response.statusCode).toBe(200);
    expect(response.cookies.every((cookie) => cookie.value === '' && cookie.maxAge === 0)).toBe(true);
    expect(await liveRefreshTokens(session.userId)).toBe(0);
  });
});

describe('the auth guard', () => {
  it('refuses a state-changing cookie-session request without the CSRF header with 403', async () => {
    const session = await signedIn();

    const response = await getApp().inject({
      method: 'DELETE',
      url: '/api/v1/users/me',
      headers: { cookie: session.cookieSession.cookie },
      payload: { email: session.identity.email },
    });

    expect(response.statusCode).toBe(403);
    expect(errorCode(response)).toBe('AUTH_CSRF_INVALID');
    expect(await liveRefreshTokens(session.userId)).toBe(1);
  });

  it('still reads the session cookie when another cookie on the request is not valid percent-encoding', async () => {
    const session = await signedIn();

    const response = await getApp().inject({
      method: 'GET',
      url: '/api/v1/users/me',
      headers: { cookie: `site_tracker=%E0%A4%A; ${session.cookieSession.cookie}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<UserResponse>().user.id).toBe(session.userId);
  });

  it('logs out a cookie session even when another cookie on the request is not valid percent-encoding', async () => {
    const session = await signedIn();

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: `site_tracker=100%; ${session.cookieSession.cookie}` },
    });

    expect(response.statusCode).toBe(200);
    expect(await liveRefreshTokens(session.userId)).toBe(0);
  });

  it('answers a request with no session at all with 401 AUTH_SESSION_REQUIRED', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/users/me' });

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('AUTH_SESSION_REQUIRED');
  });

  it('answers a bearer token that is not one this app signed with 401 AUTH_ACCESS_TOKEN_INVALID', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/users/me', headers: { authorization: 'Bearer not.a.token' } });

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('AUTH_ACCESS_TOKEN_INVALID');
  });
});

describe('reading users', () => {
  it('lets a user read themselves through `me` and refuses them another user with 403 USER_READ_FORBIDDEN', async () => {
    const session = await signedIn();
    const other = await createTestUser();

    const me = await getApp().inject({ method: 'GET', url: '/api/v1/users/me', headers: session.bearer });
    const someoneElse = await getApp().inject({ method: 'GET', url: `/api/v1/users/${other.user.id}`, headers: session.bearer });

    expect(me.json<UserResponse>().user.email).toBe(session.identity.email);
    expect(someoneElse.statusCode).toBe(403);
    expect(errorCode(someoneElse)).toBe('USER_READ_FORBIDDEN');
  });

  it('answers a root admin asking for a user id that is not a uuid with 400, not a server error', async () => {
    const admin = await createTestUser({ isRootAdmin: true });

    const response = await getApp().inject({ method: 'GET', url: '/api/v1/users/not-a-user-id', headers: admin.headers });

    expect(response.statusCode).toBe(400);
  });

  it('answers a root admin asking for a well-formed id nobody holds with 404 USER_NOT_FOUND', async () => {
    const admin = await createTestUser({ isRootAdmin: true });

    const response = await getApp().inject({ method: 'GET', url: `/api/v1/users/${randomUUID()}`, headers: admin.headers });

    expect(response.statusCode).toBe(404);
    expect(errorCode(response)).toBe('USER_NOT_FOUND');
  });
});

describe('profile, username and preferences', () => {
  it('saves a lowercased email and trimmed names, and refuses one another account holds with 409 ACCOUNT_EMAIL_TAKEN', async () => {
    const session = await signedIn();
    const other = await signedIn();
    const fresh = newIdentity().email;

    const saved = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { email: fresh.toUpperCase(), firstName: ' Grace ', lastName: 'Hopper', currentPassword: PASSWORD },
    });
    const taken = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { email: other.identity.email, firstName: 'Grace', lastName: 'Hopper', currentPassword: PASSWORD },
    });

    expect(saved.json<UserResponse>().user).toMatchObject({ email: fresh, firstName: 'Grace' });
    expect(taken.statusCode).toBe(409);
    expect(errorCode(taken)).toBe('ACCOUNT_EMAIL_TAKEN');
    expect(refusedField(taken)).toBe('email');
  });

  it('lets a user keep their own username and refuses another account\'s with 409 ACCOUNT_USERNAME_TAKEN', async () => {
    const session = await signedIn();
    const other = await signedIn();

    const same = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { ...profileOf(session), username: session.identity.username.toUpperCase() },
    });
    const taken = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { ...profileOf(session), username: other.identity.username },
    });

    expect(same.statusCode).toBe(200);
    expect(taken.statusCode).toBe(409);
    expect(errorCode(taken)).toBe('ACCOUNT_USERNAME_TAKEN');
    expect(refusedField(taken)).toBe('username');
  });

  // Email and username have separate unique indexes, so one account's username and another's
  // email can hold the same string (two renames racing make it). The other account's row is
  // written last, so Postgres returns the subject's own row first for the OR lookup.
  it('refuses an email that is the subject\'s own username but another account\'s email with 409 ACCOUNT_EMAIL_TAKEN, not a server error', async () => {
    const session = await signedIn();
    const other = await signedIn();
    const shared = newIdentity().email;
    await getPrisma().user.update({ where: { id: session.userId }, data: { username: shared } });
    await getPrisma().user.update({ where: { id: other.userId }, data: { email: shared } });

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { email: shared, firstName: 'Grace', lastName: 'Hopper', currentPassword: PASSWORD },
    });

    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe('ACCOUNT_EMAIL_TAKEN');
  });

  it('refuses a username that is the subject\'s own email but another account\'s username with 409 ACCOUNT_USERNAME_TAKEN, not a server error', async () => {
    const session = await signedIn();
    const other = await signedIn();
    await getPrisma().user.update({ where: { id: other.userId }, data: { username: session.identity.email } });

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      // A fresh email, so the save reaches the username check: the planted username is also the
      // subject's current email, which the email check would refuse first.
      payload: { ...profileOf(session), email: newIdentity().email, username: session.identity.email, currentPassword: PASSWORD },
    });

    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe('ACCOUNT_USERNAME_TAKEN');
  });

  it('leaves an omitted preference unchanged and clears one sent as null', async () => {
    const session = await signedIn();
    await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/preferences',
      headers: session.bearer,
      payload: { timezone: 'America/New_York', locale: 'en-GB' },
    });

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/preferences',
      headers: session.bearer,
      payload: { timezone: null },
    });

    expect(response.statusCode).toBe(200);
    const stored = await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } });
    expect(stored.timezone).toBeNull();
    expect(stored.locale).toBe('en-GB');
  });

  it('refuses a time zone the server does not know with 422 TIME_ZONE_UNKNOWN and keeps the saved one', async () => {
    const session = await signedIn();
    await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/preferences',
      headers: session.bearer,
      payload: { timezone: 'America/Chicago' },
    });

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/preferences',
      headers: session.bearer,
      payload: { timezone: 'Mars/Olympus' },
    });

    expect(response.statusCode).toBe(422);
    expect(errorCode(response)).toBe('TIME_ZONE_UNKNOWN');
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } })).timezone).toBe('America/Chicago');
  });

  it('refuses a user editing somebody else\'s profile with 403 USER_WRITE_FORBIDDEN and changes nothing', async () => {
    const session = await signedIn();
    const other = await signedIn();

    const response = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${other.userId}/profile`,
      headers: session.bearer,
      payload: { email: newIdentity().email, firstName: 'Mallory', lastName: 'Intruder' },
    });

    expect(response.statusCode).toBe(403);
    expect(errorCode(response)).toBe('USER_WRITE_FORBIDDEN');
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: other.userId } })).firstName).toBe('Ada');
  });
});

describe('passwords', () => {
  it('changes the password, keeps the caller\'s cookie session and revokes every other session', async () => {
    const session = await signedIn();
    await login(session.identity.email);
    expect(await liveRefreshTokens(session.userId)).toBe(2);

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/users/me/password',
      headers: { ...session.cookieSession, 'content-type': 'application/json' },
      payload: { currentPassword: PASSWORD, newPassword: 'BatteryStaple7' },
    });

    expect(response.statusCode).toBe(200);
    const live = await getPrisma().refreshToken.findMany({ where: { userId: session.userId, revokedAt: null } });
    expect(live.map((row) => row.tokenHash)).toEqual([hashRefreshToken(session.refreshToken)]);
    expect((await login(session.identity.email)).statusCode).toBe(401);
    expect((await login(session.identity.email, 'BatteryStaple7')).statusCode).toBe(200);
  });

  it('changes the caller\'s own email with their current password, keeps the session that sent it and revokes every other one', async () => {
    const session = await signedIn();
    await login(session.identity.email);
    const email = newIdentity().email;

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: { ...session.cookieSession, 'content-type': 'application/json' },
      payload: { ...profileOf(session), email, currentPassword: PASSWORD },
    });

    expect(response.statusCode).toBe(200);
    const live = await getPrisma().refreshToken.findMany({ where: { userId: session.userId, revokedAt: null } });
    expect(live.map((row) => row.tokenHash)).toEqual([hashRefreshToken(session.refreshToken)]);
    expect((await login(email)).statusCode).toBe(200);
  });

  it.each([
    ['without the current password', undefined, 'CURRENT_PASSWORD_REQUIRED'],
    ['with a wrong current password', 'NotIt12345', 'INVALID_CURRENT_PASSWORD'],
  ])('refuses the caller\'s own new email sent %s with 422, naming the password field, and saves nothing and ends no session', async (_sent, currentPassword, code) => {
    const session = await signedIn();
    await login(session.identity.email);

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { ...profileOf(session), firstName: 'Changed', email: newIdentity().email, currentPassword },
    });

    expect(response.statusCode).toBe(422);
    expect(errorCode(response)).toBe(code);
    expect(refusedField(response)).toBe('currentPassword');
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: session.userId }, select: { email: true, firstName: true } }))
      .resolves.toEqual({ email: session.identity.email, firstName: 'Ada' });
    expect(await liveRefreshTokens(session.userId)).toBe(2);
  });

  it('lets a root admin change another account\'s email without a password, ending none of its sessions', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    const email = newIdentity().email;

    const response = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/profile`,
      headers: admin.headers,
      payload: { ...profileOf(session), email },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<UserResponse>().user.email).toBe(email);
    expect(await liveRefreshTokens(session.userId)).toBe(1);
  });

  it('refuses a wrong current password with 422 INVALID_CURRENT_PASSWORD and leaves the password as it was', async () => {
    const session = await signedIn();

    const wrongCurrent = await getApp().inject({
      method: 'POST',
      url: '/api/v1/users/me/password',
      headers: session.bearer,
      payload: { currentPassword: 'NotIt12345', newPassword: 'BatteryStaple7' },
    });

    expect(errorCode(wrongCurrent)).toBe('INVALID_CURRENT_PASSWORD');
    expect(refusedField(wrongCurrent)).toBe('currentPassword');
    expect((await login(session.identity.email)).statusCode).toBe(200);
  });

  it('lets a root admin send a person a password reset link, leaving their password and sessions as they are until they use it (#849)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    const sessionsBefore = await liveRefreshTokens(session.userId);

    const response = await getApp().inject({
      method: 'POST',
      url: `/api/v1/users/${session.userId}/reset-password`,
      headers: withoutJsonBodyHeaders(admin.headers),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ outcome: string }>()).toEqual({ outcome: PasswordResetLinkOutcome.SENT });
    expect(await getPrisma().passwordResetToken.count({ where: { userId: session.userId, usedAt: null, cancelledAt: null } })).toBe(1);
    expect(await liveRefreshTokens(session.userId)).toBe(sessionsBefore);
    expect((await login(session.identity.email)).statusCode).toBe(200);
  });

  it('refuses a password reset from a user who is not a root admin with 403', async () => {
    const session = await signedIn();
    const other = await signedIn();

    const response = await getApp().inject({
      method: 'POST',
      url: `/api/v1/users/${other.userId}/reset-password`,
      headers: session.bearer,
    });

    expect(response.statusCode).toBe(403);
    expect((await login(other.identity.email)).statusCode).toBe(200);
  });
});

describe('account lifecycle', () => {
  it('inactivating your own account keeps your session, revokes the others, and lets you reactivate', async () => {
    const session = await signedIn();
    await login(session.identity.email);

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/v1/users/me/disable',
      headers: session.cookieSession,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<UserResponse>().user.status).toBe('INACTIVE');
    expect(response.cookies).toEqual([]);
    const live = await getPrisma().refreshToken.findMany({ where: { userId: session.userId, revokedAt: null } });
    expect(live.map((row) => row.tokenHash)).toEqual([hashRefreshToken(session.refreshToken)]);

    const reactivated = await getApp().inject({
      method: 'POST',
      url: '/api/v1/users/me/enable',
      headers: session.cookieSession,
    });
    expect(reactivated.json<UserResponse>().user.status).toBe('ACTIVE');
  });

  it('an account a root admin set inactive loses every session but can sign in again, as inactive, to come back', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();

    await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/status`,
      headers: admin.headers,
      payload: { status: 'INACTIVE' },
    });
    expect(await liveRefreshTokens(session.userId)).toBe(0);

    const signIn = await login(session.identity.email);
    expect(signIn.statusCode).toBe(200);
    expect(signIn.json<AuthResponse>().user.status).toBe('INACTIVE');
  });

  it('lets a root admin set a user inactive and back to active without touching the admin\'s own cookies', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();

    const disabled = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/status`,
      headers: admin.headers,
      payload: { status: 'INACTIVE' },
    });
    const enabled = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/status`,
      headers: admin.headers,
      payload: { status: 'ACTIVE' },
    });

    expect(disabled.cookies).toEqual([]);
    expect(enabled.cookies).toEqual([]);
    expect(enabled.json<UserResponse>().user.status).toBe('ACTIVE');
    expect((await login(session.identity.email)).statusCode).toBe(200);
  });

  it('refuses to delete an active account with 409 and a mistyped confirmation email with 400, then deletes it', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    const deleteWith = (email: string) => getApp().inject({
      method: 'DELETE',
      url: `/api/v1/users/${session.userId}`,
      headers: admin.headers,
      payload: { email },
    });

    const whileActive = await deleteWith(session.identity.email);
    await getPrisma().user.update({ where: { id: session.userId }, data: { status: 'INACTIVE' } });
    const mistyped = await deleteWith(`x${session.identity.email}`);
    expect(await getPrisma().user.findUnique({ where: { id: session.userId } })).not.toBeNull();
    expect(await liveRefreshTokens(session.userId)).toBe(1);
    const deleted = await deleteWith(session.identity.email);

    expect(errorCode(whileActive)).toBe('ACCOUNT_DELETE_REQUIRES_INACTIVE');
    expect(errorCode(mistyped)).toBe('ACCOUNT_DELETE_CONFIRMATION_MISMATCH');
    expect(deleted.statusCode).toBe(200);
    expect(await getPrisma().user.findUnique({ where: { id: session.userId } })).toBeNull();
    expect(await getPrisma().refreshToken.count({ where: { userId: session.userId } })).toBe(0);
  });
  it('treats setting an already inactive account inactive as a no-op that leaves its sessions alone', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    await getPrisma().user.update({ where: { id: session.userId }, data: { status: 'INACTIVE' } });
    const before = await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } });

    const response = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/status`,
      headers: admin.headers,
      payload: { status: 'INACTIVE' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<UserResponse>().user.status).toBe('INACTIVE');
    expect(await liveRefreshTokens(session.userId)).toBe(1);
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } })).updatedAt).toEqual(before.updatedAt);
  });

  it('refuses to delete an inactive account that still belongs to a league with 409, and keeps it', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    const league = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: session.bearer,
      payload: buildCreateLeaguePayload('Blocks Account Delete'),
    });
    expect(league.statusCode).toBe(201);
    await getPrisma().user.update({ where: { id: session.userId }, data: { status: 'INACTIVE' } });

    const response = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/users/${session.userId}`,
      headers: admin.headers,
      payload: { email: session.identity.email },
    });

    expect(errorCode(response)).toBe('ACCOUNT_DELETE_DEPENDENCIES_EXIST');
    expect(await getPrisma().user.findUnique({ where: { id: session.userId } })).not.toBeNull();
    expect(await liveRefreshTokens(session.userId)).toBe(1);
  });

  it('answers a root admin why an account cannot be deleted, each reason as it stands now, in a fixed number of statements (#4662)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const named = await createTestUser({ isRootAdmin: true });
    const deletion = async () => {
      const { result, statements } = await recordStatements(() => getApp().inject({ method: 'GET', url: API_ROUTES.users.deletion(named.user.id), headers: admin.headers }));
      expect(result.statusCode).toBe(200);
      return { ...zUserDeletionResponse.parse(result.json()), statements: statements.length };
    };

    // The account asked about.
    expect(await deletion()).toEqual({ refusal: 'ACCOUNT_ACTIVE', statements: 1 });

    await getPrisma().user.update({ where: { id: named.user.id }, data: { status: 'INACTIVE' } });
    // And the other root admins, its leagues, its teams and the teams it created.
    expect(await deletion()).toEqual({ refusal: null, statements: 5 });

    await getPrisma().user.update({ where: { id: named.user.id }, data: { status: 'ACTIVE' } });
    for (const name of ['First Held League', 'Second Held League']) {
      const league = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: named.headers, payload: buildCreateLeaguePayload(name) });
      expect(league.statusCode).toBe(201);
    }
    await getPrisma().user.update({ where: { id: named.user.id }, data: { status: 'INACTIVE' } });
    expect(await deletion()).toEqual({ refusal: 'LEAGUE_RECORDS', statements: 5 });
  });
});

describe('the root-admin role', () => {
  it('grants the role without signing anyone out, takes effect on the next sign-in, and revokes sessions on removal', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    const setRole = (isRootAdmin: boolean) => getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/profile`,
      headers: admin.headers,
      payload: { ...profileOf(session), isRootAdmin },
    });

    expect((await setRole(true)).statusCode).toBe(200);
    expect(await liveRefreshTokens(session.userId)).toBe(1);
    const stillOldToken = await getApp().inject({ method: 'GET', url: '/api/v1/customers/users', headers: session.bearer });
    const relogin = (await login(session.identity.email)).json<AuthResponse>();
    const withNewToken = await getApp().inject({
      method: 'GET',
      url: '/api/v1/customers/users',
      headers: { authorization: `Bearer ${relogin.tokens.accessToken}` },
    });

    expect(stillOldToken.statusCode).toBe(403);
    expect(withNewToken.statusCode).toBe(200);

    expect((await setRole(false)).statusCode).toBe(200);
    expect(await liveRefreshTokens(session.userId)).toBe(0);
  });

  it('refuses a user who is not a root admin granting themselves the role with 403', async () => {
    const session = await signedIn();

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: session.bearer,
      payload: { ...profileOf(session), firstName: 'Sneaky', isRootAdmin: true },
    });

    expect(response.statusCode).toBe(403);
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } })).firstName).toBe('Ada');
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } })).isRootAdmin).toBe(false);
  });

  it('lets a root admin step down while another root admin remains', async () => {
    await createTestUser({ isRootAdmin: true });
    const admin = await createTestUser({ isRootAdmin: true });

    const response = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/me/profile',
      headers: admin.headers,
      payload: { email: admin.user.email, firstName: admin.user.firstName, lastName: admin.user.lastName, isRootAdmin: false },
    });

    expect(response.statusCode).toBe(200);
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: admin.user.id } })).isRootAdmin).toBe(false);
  });

  it('treats re-sending the role a user already holds as no role change, signing no one out', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();
    await getPrisma().user.update({ where: { id: session.userId }, data: { isRootAdmin: true } });

    const response = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/profile`,
      headers: admin.headers,
      payload: { ...profileOf(session), isRootAdmin: true },
    });

    expect(response.statusCode).toBe(200);
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } })).isRootAdmin).toBe(true);
    expect(await liveRefreshTokens(session.userId)).toBe(1);
  });

  it('saves a role and a name change together or not at all: when the name write is refused, the granted role is not kept either', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const session = await signedIn();

    const response = await whileTableRefuses(getPrisma(), 'users', 'UPDATE', () => getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${session.userId}/profile`,
      headers: admin.headers,
      payload: { ...profileOf(session), firstName: 'Renamed', isRootAdmin: true },
    }), "NEW.first_name = 'Renamed'");

    expect(response.statusCode).toBe(500);
    const after = await getPrisma().user.findUniqueOrThrow({ where: { id: session.userId } });
    expect([after.firstName, after.isRootAdmin]).toEqual(['Ada', false]);
  });
});

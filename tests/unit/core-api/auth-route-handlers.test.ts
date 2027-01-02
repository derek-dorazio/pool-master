/**
 * The auth route handlers (#1482), called with stand-in auth, password reset and email change
 * undo services: which session cookies each answer sets or clears, where a refresh token is read
 * from, the status each refusal is sent with, and that an error the handler does not own reaches
 * the global error handler unchanged.
 */
import { createSessionCookies } from '../../../packages/core-api/src/core/session-cookies';
import { expect } from '@jest/globals';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { EmailChangeUndoService } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import { createAuthHandlers } from '../../../packages/core-api/src/modules/auth/handler';
import { PasswordResetService } from '../../../packages/core-api/src/modules/auth/password-reset-service';
import { buildUser } from '../../factories';
import { callHandler, stubRequest } from '../../support/handler-call';
import { refusal } from '../../support/refusal';
import { stubInstance } from '../../support/stub-instance';
import { TEST_SIGN_IN_LIMITS } from '../../support/system-config';
import { CodedError } from '@poolmaster/shared/domain';

const boom = new Error('database down');
const tokens = { accessToken: 'a', refreshToken: 'r', csrfToken: 'c', accessTokenSeconds: 900, refreshTokenSeconds: 604_800, sessionId: 's' };
const session = { user: buildUser({ id: 'user-1' }), tokens };
const cookie = 'poolmaster_refresh=cookie-token';
const rejected = new CodedError('INVALID_CREDENTIALS', 'Wrong password');

function auth(overrides: Partial<AuthService> = {}) {
  return {
    register: jest.fn((..._args: unknown[]) => Promise.resolve(session)),
    login: jest.fn((..._args: unknown[]) => Promise.resolve(session)),
    refresh: jest.fn((..._args: unknown[]) => Promise.resolve(tokens)),
    logout: jest.fn((..._args: unknown[]) => Promise.resolve()),
    ...overrides,
  };
}
function resets(overrides: Partial<PasswordResetService> = {}) {
  return {
    linkMinutes: 10,
    assertRequestAllowed: jest.fn(),
    requestReset: jest.fn((..._args: unknown[]) => Promise.resolve()),
    assertConfirmAllowed: jest.fn(),
    confirmReset: jest.fn((..._args: unknown[]) => Promise.resolve()),
    ...overrides,
  };
}
function undos(overrides: Partial<EmailChangeUndoService> = {}) {
  return { assertUndoAllowed: jest.fn(), undo: jest.fn((..._args: unknown[]) => Promise.resolve()), ...overrides };
}
const handlersOver = (a = auth(), r = resets(), u = undos()) => createAuthHandlers(
  stubInstance(AuthService, a),
  stubInstance(PasswordResetService, r),
  stubInstance(EmailChangeUndoService, u),
  new SignInRateLimit({ now: () => new Date(), ...TEST_SIGN_IN_LIMITS }),
  createSessionCookies('test'),
);
const registration = { username: 'ada', email: 'Ada@Example.test', password: 'pw', firstName: 'Ada', lastName: 'L', timezone: 'UTC' };
const sessionCookies = expect.arrayContaining([expect.stringContaining('poolmaster_refresh=r')]) as unknown;

describe('register and login handlers', () => {
  it('registers an account with 201, its session cookies and the user, the refresh token and the session id left out of the body', async () => {
    const fake = auth();

    const reply = await callHandler(handlersOver(fake).register, stubRequest({ body: registration }));

    expect(fake.register).toHaveBeenCalledWith('ada', 'Ada@Example.test', 'pw', 'Ada', 'L', { timezone: 'UTC', locale: undefined });
    expect(reply).toMatchObject({ statusCode: 201, headers: { 'set-cookie': sessionCookies }, body: { user: { id: 'user-1' } } });
    expect(reply.body).toHaveProperty('tokens', { accessToken: 'a', csrfToken: 'c' });
  });

  it('signs in with an email or a username, answering with the session cookies', async () => {
    const fake = auth();
    const handlers = handlersOver(fake);

    const byEmail = await callHandler(handlers.login, stubRequest({ body: { identifier: 'ada@example.test', password: 'pw' } }));
    await callHandler(handlers.login, stubRequest({ body: { identifier: 'ada', password: '' } }));

    expect(byEmail).toMatchObject({ statusCode: 200, headers: { 'set-cookie': sessionCookies }, body: { user: { id: 'user-1' } } });
    expect(byEmail.body).toHaveProperty('tokens', { accessToken: 'a', csrfToken: 'c' });
    expect(fake.login).toHaveBeenCalledTimes(2);
    expect(fake.login).toHaveBeenNthCalledWith(1, 'ada@example.test', 'pw');
    expect(fake.login).toHaveBeenNthCalledWith(2, 'ada', '');
  });

  it.each([
    ['register', 'register', () => stubRequest({ body: { ...registration, email: 'no-domain' } })],
    ['login', 'login', () => stubRequest({ body: { identifier: 'ada', password: 'pw' } })],
  ] as const)('%s answers a refused attempt with the error\'s own status and code, and passes anything else on', async (handler, method, request) => {
    const refused = handlersOver(auth({ [method]: () => Promise.reject(rejected) }));
    const broken = handlersOver(auth({ [method]: () => Promise.reject(boom) }));

    await expect(callHandler(refused[handler], request())).rejects.toBe(rejected);
    await expect(callHandler(broken[handler], request())).rejects.toBe(boom);
  });
});

describe('refresh and logout handlers', () => {
  it('refreshes with the body\'s token over the cookie\'s, and with the cookie\'s when the body has none, answering the new refresh token only as a cookie', async () => {
    const fake = auth();
    const handlers = handlersOver(fake);

    const fromBody = await callHandler(handlers.refresh, stubRequest({ body: { refreshToken: 'body-token' }, headers: { cookie } }));
    await callHandler(handlers.refresh, stubRequest({ headers: { cookie } }));

    expect(fake.refresh).toHaveBeenCalledTimes(2);
    expect(fake.refresh).toHaveBeenNthCalledWith(1, 'body-token');
    expect(fake.refresh).toHaveBeenNthCalledWith(2, 'cookie-token');
    expect(fromBody).toMatchObject({ headers: { 'set-cookie': sessionCookies } });
    expect(fromBody.body).toEqual({ accessToken: 'a', csrfToken: 'c' });
  });

  it('refuses a refresh with no token anywhere with 401 INVALID_REFRESH_TOKEN', async () => {
    const fake = auth();

    const reply = await callHandler(handlersOver(fake).refresh, stubRequest({ body: {} }));

    expect(reply).toMatchObject({ statusCode: 401, body: { error: { code: 'INVALID_REFRESH_TOKEN' } } });
    expect(fake.refresh).not.toHaveBeenCalled();
  });

  it('passes a refused refresh on to the error handler, and anything else too', async () => {
    const request = () => stubRequest({ body: { refreshToken: 'stale' } });
    const revoked = new CodedError('INVALID_REFRESH_TOKEN', 'Revoked');
    const refused = handlersOver(auth({ refresh: () => Promise.reject(revoked) }));
    const broken = handlersOver(auth({ refresh: () => Promise.reject(boom) }));

    await expect(callHandler(refused.refresh, request())).rejects.toBe(revoked);
    await expect(callHandler(broken.refresh, request())).rejects.toBe(boom);
  });

  it('revokes the session a logout names, and clears the cookies whether or not it names one', async () => {
    const fake = auth();
    const handlers = handlersOver(fake);

    const withToken = await callHandler(handlers.logout, stubRequest({ headers: { cookie } }));
    const without = await callHandler(handlers.logout, stubRequest({}));

    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(fake.logout).toHaveBeenCalledWith('cookie-token');
    for (const reply of [withToken, without]) {
      expect(reply).toMatchObject({ body: { success: true }, headers: { 'set-cookie': expect.arrayContaining([expect.stringContaining('Max-Age=0')]) as unknown } });
    }
  });
});

describe('password reset and email change undo handlers', () => {
  it('answers a reset request with 202 and how long its link works once its address is under the limit, and runs the reset for its identifier', async () => {
    const r = resets();

    const reply = await callHandler(handlersOver(auth(), r).requestPasswordReset, stubRequest({ body: { identifier: 'ada@example.test' }, ip: '10.0.0.1' }));

    expect(r.assertRequestAllowed).toHaveBeenCalledWith('10.0.0.1');
    expect(r.requestReset).toHaveBeenCalledWith('ada@example.test');
    expect(reply).toMatchObject({ statusCode: 202, body: { success: true, linkValidMinutes: 10 } });
  });

  it('refuses a rate-limited reset request with its own status and code, and runs no reset', async () => {
    const r = resets({ assertRequestAllowed: () => { throw refusal('PASSWORD_RESET_RATE_LIMITED', 429, 'Slow down'); } });

    await expect(callHandler(handlersOver(auth(), r).requestPasswordReset, stubRequest({ body: { identifier: 'ada' } })))
      .rejects.toMatchObject({ statusCode: 429, code: 'PASSWORD_RESET_RATE_LIMITED' });
    expect(r.requestReset).not.toHaveBeenCalled();
  });

  it('passes an unexpected failure checking the reset limit on to the global error handler', async () => {
    const r = resets({ assertRequestAllowed: () => { throw boom; } });

    await expect(callHandler(handlersOver(auth(), r).requestPasswordReset, stubRequest({ body: { identifier: 'ada' } }))).rejects.toBe(boom);
  });

  it('confirms a reset with the token and the new password', async () => {
    const r = resets();
    const body = { token: 't', newPassword: 'n' };

    const reply = await callHandler(handlersOver(auth(), r).confirmPasswordReset, stubRequest({ body }));

    expect(r.confirmReset).toHaveBeenCalledWith('t', 'n');
    expect(reply.body).toEqual({ success: true });
  });

  it('answers a refused reset confirm with its own status and code, and passes anything else on', async () => {
    const request = () => stubRequest({ body: { token: 't', newPassword: 'n' } });
    const refused = handlersOver(auth(), resets({ confirmReset: () => Promise.reject(refusal('PASSWORD_RESET_LINK_INVALID', 400, 'Used')) }));
    const broken = handlersOver(auth(), resets({ confirmReset: () => Promise.reject(boom) }));

    await expect(callHandler(refused.confirmPasswordReset, request())).rejects.toMatchObject({ statusCode: 400, code: 'PASSWORD_RESET_LINK_INVALID' });
    await expect(callHandler(broken.confirmPasswordReset, request())).rejects.toBe(boom);
  });

  it('undoes an email change, answers a refused one with its own status and code, and passes anything else on', async () => {
    const request = () => stubRequest({ body: { token: 't' } });
    const u = undos();
    const refused = handlersOver(auth(), resets(), undos({ undo: () => Promise.reject(Object.assign(new Error('Taken'), { code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN', statusCode: 409 })) }));
    const broken = handlersOver(auth(), resets(), undos({ undo: () => Promise.reject(boom) }));

    expect((await callHandler(handlersOver(auth(), resets(), u).undoEmailChange, request())).body).toEqual({ success: true });
    expect(u.undo).toHaveBeenCalledWith('t');
    await expect(callHandler(refused.undoEmailChange, request())).rejects.toMatchObject({ statusCode: 409, code: 'EMAIL_CHANGE_UNDO_ADDRESS_TAKEN' });
    await expect(callHandler(broken.undoEmailChange, request())).rejects.toBe(boom);
  });
});

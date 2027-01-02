/**
 * The user route handlers (#1482), called with a stand-in user service: `me` read as the caller,
 * the one error arm every operation shares, and which session cookies a change to your own
 * account sets or clears.
 */
import { createSessionCookies } from '../../../packages/core-api/src/core/session-cookies';
import { expect } from '@jest/globals';
import { AccountDeleteRefusal, OptionalEmailCategory, CodedError } from '@poolmaster/shared/domain';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { EmailPreferencesService } from '../../../packages/core-api/src/modules/email/email-preferences-service';
import { createUserHandlers } from '../../../packages/core-api/src/modules/users/handler';
import { UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { buildUser } from '../../factories';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { stubInstance } from '../../support/stub-instance';

const boom = new Error('database down');
const me = authUser('user-1');
const admin = authUser('admin', { isRootAdmin: true });
const cookie = 'poolmaster_refresh=refresh-1';

function userService(overrides: Partial<UserService> = {}) {
  const answer = (userId: string) => Promise.resolve(buildUser({ id: userId }));
  const defaults = {
    readUser: jest.fn((_actor: unknown, userId: string) => answer(userId)),
    deletionRefusal: jest.fn((..._args: unknown[]) => Promise.resolve<AccountDeleteRefusal | null>(AccountDeleteRefusal.ACCOUNT_ACTIVE)),
    writableUser: jest.fn((_actor: unknown, userId: string) => answer(userId)),
    updateProfile: jest.fn((_actor: unknown, userId: string, ..._rest: unknown[]) => answer(userId)),
    updatePreferences: jest.fn((_actor: unknown, userId: string, ..._rest: unknown[]) => answer(userId)),
    changeOwnPassword: jest.fn((..._args: unknown[]) => Promise.resolve()),
    resetPassword: jest.fn((..._args: unknown[]) => Promise.resolve({ outcome: 'SENT' })),
    disableUser: jest.fn((_actor: unknown, userId: string, ..._rest: unknown[]) => answer(userId)),
    enableUser: jest.fn((_actor: unknown, userId: string) => answer(userId)),
    setStatus: jest.fn((_actor: unknown, userId: string, ..._rest: unknown[]) => answer(userId)),
    deleteUser: jest.fn((..._args: unknown[]) => Promise.resolve()),
    setRootAdmin: jest.fn((..._args: unknown[]) => Promise.resolve()),
  } satisfies Partial<UserService>;
  return Object.assign(defaults, overrides);
}
const authService = { issueSessionForUser: jest.fn(() => Promise.resolve({ accessToken: 'a', refreshToken: 'r', csrfToken: 'c', accessTokenSeconds: 900, refreshTokenSeconds: 604_800, sessionId: 's' })) };
const emailPreferences = {
  read: jest.fn((..._args: unknown[]) => Promise.resolve({ preferences: [], emailSuppression: null })),
  set: jest.fn((..._args: unknown[]) => Promise.resolve({ preferences: [{ category: OptionalEmailCategory.RESULTS, enabled: false }], emailSuppression: null })),
} satisfies Partial<EmailPreferencesService>;
const payments = { listForPayer: jest.fn((..._args: unknown[]) => Promise.resolve([])) };
const handlersOver = (fake: ReturnType<typeof userService>) => createUserHandlers(
  stubInstance(UserService, fake),
  stubInstance(AuthService, authService),
  stubInstance(EmailPreferencesService, emailPreferences),
  payments,
  createSessionCookies('test'),
);
const actorOf = (user: ReturnType<typeof authUser>) => ({ userId: user.userId, isRootAdmin: user.isRootAdmin });

describe('user handlers: the actor and the subject', () => {
  it('answers why the subject cannot be deleted yet, for the caller\'s own account and for the one a root admin names (#4662)', async () => {
    const fake = userService();

    const own = await callHandler(handlersOver(fake).readDeletion, stubRequest({ params: { userId: 'me' }, authUser: me }));
    await callHandler(handlersOver(fake).readDeletion, stubRequest({ params: { userId: 'user-2' }, authUser: admin }));

    expect(own.body).toEqual({ refusal: 'ACCOUNT_ACTIVE' });
    expect(fake.deletionRefusal).toHaveBeenNthCalledWith(1, actorOf(me), me.userId);
    expect(fake.deletionRefusal).toHaveBeenNthCalledWith(2, actorOf(admin), 'user-2');
  });

  it('refuses any user operation with no session with 401 AUTH_SESSION_REQUIRED', async () => {
    const fake = userService();

    const reply = await callHandler(handlersOver(fake).readUser, stubRequest({ params: { userId: 'me' } }));

    expect(reply).toMatchObject({ statusCode: 401, body: { error: { code: 'AUTH_SESSION_REQUIRED' } } });
    expect(fake.readUser).not.toHaveBeenCalled();
  });

  it('reads `me` as the caller, and any other id as that user', async () => {
    const fake = userService();
    const handlers = handlersOver(fake);

    const mine = await callHandler(handlers.readUser, stubRequest({ params: { userId: 'me' }, authUser: me }));
    await callHandler(handlers.readUser, stubRequest({ params: { userId: 'user-2' }, authUser: admin }));

    expect(fake.readUser.mock.calls).toEqual([[actorOf(me), 'user-1'], [actorOf(admin), 'user-2']]);
    expect(mine.body).toMatchObject({ user: { id: 'user-1' } });
  });

  it('passes a refusal from the user service on to the error handler as thrown', async () => {
    const refused = new CodedError('ROOT_ADMIN_ACCESS_REQUIRED', 'Not yours');
    const handlers = handlersOver(userService({ readUser: () => Promise.reject(refused) }));

    await expect(callHandler(handlers.readUser, stubRequest({ params: { userId: 'me' }, authUser: me }))).rejects.toBe(refused);
  });

  it('passes an unexpected failure on to the global error handler', async () => {
    const handlers = handlersOver(userService({ readUser: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.readUser, stubRequest({ params: { userId: 'me' }, authUser: me }))).rejects.toBe(boom);
  });
});

describe('user handlers: reads and profile writes', () => {
  it('updates the caller\'s profile (username and role riding with it) and preferences, answering with the user, and passes the caller\'s own session to the profile save, which keeps it', async () => {
    const fake = userService();
    const handlers = handlersOver(fake);
    const request = (body: unknown) => stubRequest({ params: { userId: 'me' }, body, headers: { cookie }, authUser: me });

    const profile = await callHandler(handlers.updateProfile, request({ firstName: 'Ada', username: 'ada', isRootAdmin: false }));
    await callHandler(handlers.updatePreferences, request({ colorScheme: 'DARK' }));

    expect(profile.body).toMatchObject({ user: { id: 'user-1' } });
    expect(fake.updateProfile).toHaveBeenCalledWith(actorOf(me), 'user-1', { firstName: 'Ada', username: 'ada', isRootAdmin: false }, 'refresh-1');
    expect(fake.updatePreferences).toHaveBeenCalledWith(actorOf(me), 'user-1', { colorScheme: 'DARK' });
  });

  it('reads and sets the caller\'s email preferences', async () => {
    const handlers = handlersOver(userService());

    const read = await callHandler(handlers.readEmailPreferences, stubRequest({ params: { userId: 'me' }, authUser: me }));
    const set = await callHandler(handlers.updateEmailPreference, stubRequest({
      params: { userId: 'me' }, body: { category: OptionalEmailCategory.RESULTS, enabled: false }, authUser: me,
    }));

    expect(read.body).toEqual({ preferences: [], emailSuppression: null });
    expect(set.body).toEqual({ preferences: [{ category: OptionalEmailCategory.RESULTS, enabled: false }], emailSuppression: null });
    expect(emailPreferences.set).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), OptionalEmailCategory.RESULTS, false, expect.anything());
  });

  it('lists the payments the caller made', async () => {
    const reply = await callHandler(handlersOver(userService()).listPayments, stubRequest({ params: { userId: 'me' }, authUser: me }));

    expect(payments.listForPayer).toHaveBeenCalledWith('user-1');
    expect(reply.body).toEqual({ payments: [] });
  });
});

describe('user handlers: credentials and lifecycle', () => {
  it('changes the caller\'s password keeping the session it was done from', async () => {
    const fake = userService();

    const reply = await callHandler(handlersOver(fake).changePassword, stubRequest({
      params: { userId: 'me' }, body: { currentPassword: 'a', newPassword: 'b' }, headers: { cookie }, authUser: me,
    }));

    expect(fake.changeOwnPassword).toHaveBeenCalledWith(actorOf(me), 'user-1', { currentPassword: 'a', newPassword: 'b', currentRefreshToken: 'refresh-1' });
    expect(reply.body).toEqual({ success: true });
  });

  it('sends a user a password reset link, answering with the outcome the service gave', async () => {
    const reply = await callHandler(handlersOver(userService()).resetPassword, stubRequest({ params: { userId: 'user-2' }, authUser: admin }));

    expect(reply.body).toEqual({ outcome: 'SENT' });
  });

  it('keeps the session the caller leaves from, passing its refresh cookie to the service', async () => {
    const fake = userService();
    const handlers = handlersOver(fake);

    await callHandler(handlers.disableUser, stubRequest({ params: { userId: 'me' }, headers: { cookie }, authUser: me }));

    expect(fake.disableUser.mock.calls).toEqual([[actorOf(me), 'user-1', 'refresh-1']]);
  });

  it('issues a fresh session when the caller comes back', async () => {
    const handlers = handlersOver(userService());

    const self = await callHandler(handlers.enableUser, stubRequest({ params: { userId: 'me' }, authUser: me }));

    expect(self.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('poolmaster_refresh=r')]));
  });

  it('sets another account\'s status for a root admin and answers the updated user, issuing no session', async () => {
    const fake = userService();

    const reply = await callHandler(handlersOver(fake).setStatus, stubRequest({ params: { userId: 'user-2' }, body: { status: 'SUSPENDED' }, authUser: admin }));

    expect(fake.setStatus).toHaveBeenCalledWith(actorOf(admin), 'user-2', 'SUSPENDED');
    expect(reply.body).toMatchObject({ user: { id: 'user-2' } });
    expect(reply.headers['set-cookie']).toBeUndefined();
  });

  it('clears the session cookies when the caller deletes their own account, and not another\'s', async () => {
    const fake = userService();
    const handlers = handlersOver(fake);

    const deletedSelf = await callHandler(handlers.deleteUser, stubRequest({ params: { userId: 'me' }, body: { email: 'user-1@example.test' }, authUser: me }));
    const deletedOther = await callHandler(handlers.deleteUser, stubRequest({ params: { userId: 'user-2' }, body: { email: 'x@example.test' }, authUser: admin }));

    expect(deletedSelf).toMatchObject({ body: { success: true }, headers: { 'set-cookie': expect.any(Array) as unknown } });
    expect(deletedOther.headers['set-cookie']).toBeUndefined();
    expect(fake.deleteUser).toHaveBeenCalledWith(actorOf(me), 'user-1', 'user-1@example.test');
  });
});

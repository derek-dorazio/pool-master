import {
  changeUserPassword,
  createLeague,
  deleteUser,
  getUser,
  getUserDeletion,
  disableUser,
  loginUser,
  enableUser,
  refreshToken,
  updateUserPreferences,
  updateUserProfile,
} from '@poolmaster/contract/sdk';
import { buildRegisteredUser } from './builders';
import {
  cleanupFunctionalData,
  createFunctionalEmail,
  createCookieSessionClient,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getSdkClient,
} from './setup';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Account Lifecycle', () => {
  it('updates profile, preferences, and password through the account SDK surface', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Account Profile User',
    });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });
    const updatedEmail = createFunctionalEmail('updated-account-profile');
    const updatedUsername = `updated-account-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    // One save (#3132): the name, the email and the username in one request.
    const profileResponse = await updateUserProfile({
      client: cookieClient,
      path: { userId: 'me' },
      body: {
        email: updatedEmail,
        firstName: 'Updated',
        lastName: 'Person',
        username: updatedUsername,
        currentPassword: user.password,
      },
    });

    expect(profileResponse.data.user.email).toBe(updatedEmail);
    expect(profileResponse.data.user.firstName).toBe('Updated');
    expect(profileResponse.data.user.lastName).toBe('Person');
    expect(profileResponse.data.user.username).toBe(updatedUsername);

    // The API resolves the zone and locale dates are shown in (#3347): a German locale writes English in Germany's region.
    const germanResponse = await updateUserPreferences({
      client: cookieClient,
      path: { userId: 'me' },
      body: { timezone: 'Europe/Berlin', locale: 'de-DE' },
    });
    expect(germanResponse.data.user).toMatchObject({ displayTimeZone: 'Europe/Berlin', displayLocale: 'en-DE' });
    // The session user's own read answers the same, as the web reads it on load.
    const germanMe = await getUser({ client: cookieClient, path: { userId: 'me' } });
    expect(germanMe.data.user).toMatchObject({ displayTimeZone: 'Europe/Berlin', displayLocale: 'en-DE' });

    const preferencesResponse = await updateUserPreferences({
      client: cookieClient,
      path: { userId: 'me' },
      body: {
        timezone: 'America/New_York',
        locale: 'en-US',
        timeFormat: '12H',
      },
    });

    expect(preferencesResponse.data.user.timezone).toBe('America/New_York');
    expect(preferencesResponse.data.user.locale).toBe('en-US');
    expect(preferencesResponse.data.user.timeFormat).toBe('12H');

    const passwordResponse = await changeUserPassword({
      client: cookieClient,
      path: { userId: 'me' },
      body: {
        currentPassword: user.password,
        newPassword: 'UpdatedPassword123!',
      },
    });

    expect(passwordResponse.data.success).toBe(true);

    const loginWithOldPassword = await loginUser({
      throwOnError: false,
      client: getSdkClient(),
      body: {
        identifier: updatedUsername,
        password: user.password,
      },
    });

    expectFunctionalError(loginWithOldPassword, {
      status: 401,
      code: 'INVALID_CREDENTIALS',
    });

    const loginWithNewPassword = await loginUser({
      client: getSdkClient(),
      body: {
        identifier: updatedUsername,
        password: 'UpdatedPassword123!',
      },
    });

    expect(loginWithNewPassword.data.user.firstName).toBe('Updated');
    expect(loginWithNewPassword.data.user.lastName).toBe('Person');
  });

  it('saves the Appearance choice, reads it back on the account, and clears it to no choice', async () => {
    const user = await buildRegisteredUser({ displayName: 'Appearance User' });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });

    const before = await getUser({ client: cookieClient, path: { userId: 'me' } });
    expect(before.data.user.colorScheme).toBeUndefined();

    const saved = await updateUserPreferences({ client: cookieClient, path: { userId: 'me' }, body: { colorScheme: 'DARK' } });
    expect(saved.data.user.colorScheme).toBe('DARK');

    const reread = await getUser({ client: cookieClient, path: { userId: 'me' } });
    expect(reread.data.user.colorScheme).toBe('DARK');

    const otherSave = await updateUserPreferences({ client: cookieClient, path: { userId: 'me' }, body: { timeFormat: '24H' } });
    expect(otherSave.data.user.colorScheme).toBe('DARK');

    const cleared = await updateUserPreferences({ client: cookieClient, path: { userId: 'me' }, body: { colorScheme: null } });
    expect(cleared.data.user.colorScheme).toBeUndefined();
  });

  it('rejects an Appearance value that is not Match my device, Light or Dark', async () => {
    const user = await buildRegisteredUser({ displayName: 'Appearance Invalid User' });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });

    // The SDK's types refuse the value, so the request goes through the client it wraps.
    const response = await cookieClient.put({
      throwOnError: false,
      security: [{ scheme: 'bearer', type: 'http' }],
      url: '/api/v1/users/{userId}/preferences',
      path: { userId: 'me' },
      headers: { 'Content-Type': 'application/json' },
      body: { colorScheme: 'SEPIA' },
    });

    expect(response.response?.status).toBe(400);
  });

  it('inactivates an account, still signs it in as inactive, and permanently deletes it with exact email confirmation', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Account Lifecycle User',
    });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });

    const inactivateResponse = await disableUser({
      client: cookieClient,
      path: { userId: 'me' },
    });

    expect(inactivateResponse.data.user.id).toBe(user.userId);
    expect(inactivateResponse.data.user).toMatchObject({ status: 'INACTIVE', accountLimit: 'HIDDEN_FROM_LEAGUES', canInactivate: false, canReactivate: true });

    const currentUserResponse = await getUser({
      client: user.client,
      path: { userId: 'me' },
    });

    expect(currentUserResponse.data.user.status).toBe('INACTIVE');

    // A9: an inactive account still signs in, because reactivating or deleting it needs a
    // session. The session that inactivated it is kept too.
    const loginResponse = await loginUser({
      client: getSdkClient(),
      body: {
        identifier: user.username,
        password: user.password,
      },
    });

    expect(loginResponse.data.user.status).toBe('INACTIVE');

    const refreshResponse = await refreshToken({
      client: cookieClient,
    });

    expect(refreshResponse.data.accessToken).toBeTruthy();

    // Hidden is not read-only (A9): the inactive account still saves its own details.
    const savedWhileInactive = await updateUserPreferences({
      client: user.client,
      path: { userId: 'me' },
      body: { timeFormat: '24H' },
    });

    expect(savedWhileInactive.data.user).toMatchObject({ status: 'INACTIVE', timeFormat: '24H' });

    const wrongDeleteResponse = await deleteUser({
      throwOnError: false,
      client: user.client,
      path: { userId: 'me' },
      body: {
        email: 'wrong@example.com',
      },
    });

    expectFunctionalError(wrongDeleteResponse, {
      status: 422,
      code: 'ACCOUNT_DELETE_CONFIRMATION_MISMATCH',
    });

    const deleteResponse = await deleteUser({
      client: user.client,
      path: { userId: 'me' },
      body: {
        email: user.email,
      },
    });

    expect(deleteResponse.data.success).toBe(true);

    const meAfterDelete = await getUser({
      throwOnError: false,
      client: user.client,
      path: { userId: 'me' },
    });

  expectFunctionalError(meAfterDelete, {
      status: 404,
      code: 'USER_NOT_FOUND',
    });

    const loginAfterDelete = await loginUser({
      throwOnError: false,
      client: getSdkClient(),
      body: {
        identifier: user.email,
        password: user.password,
      },
    });

    expectFunctionalError(loginAfterDelete, {
      status: 401,
      code: 'INVALID_CREDENTIALS',
    });
  });

  it('reactivates an inactive account and blocks permanent delete while league-scoped dependencies remain', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Account Reactivation User',
    });
    const cookieClient = createCookieSessionClient({ ...user.login.tokens, refreshToken: user.refreshToken });

    const createLeagueResponse = await createLeague({
      client: cookieClient,
      body: {
        name: 'Account Dependency League',
        leagueCode: `ACCT${user.userId.replace(/-/g, '').slice(0, 6).toUpperCase()}`,
      },
    });

    expect(createLeagueResponse.data.league.id).toBeTruthy();

    const inactivateResponse = await disableUser({
      client: cookieClient,
      path: { userId: 'me' },
    });

    expect(inactivateResponse.data.user.status).toBe('INACTIVE');

    const blockedDeleteResponse = await deleteUser({
      throwOnError: false,
      client: user.client,
      path: { userId: 'me' },
      body: {
        email: user.email,
      },
    });

    expectFunctionalError(blockedDeleteResponse, {
      status: 409,
      code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST',
    });
    const whileInLeague = await getUserDeletion({ client: user.client, path: { userId: 'me' } });
    expect(whileInLeague.data).toEqual({ refusal: 'LEAGUE_RECORDS' });

    const reactivateResponse = await enableUser({
      client: user.client,
      path: { userId: 'me' },
    });

    expect(reactivateResponse.data.user).toMatchObject({ status: 'ACTIVE', accountLimit: null, canInactivate: true, canReactivate: false });

    const deleteWhileActive = await deleteUser({
      throwOnError: false,
      client: user.client,
      path: { userId: 'me' },
      body: { email: user.email },
    });

    expectFunctionalError(deleteWhileActive, { status: 409, code: 'ACCOUNT_DELETE_REQUIRES_INACTIVE' });

    const refreshedProfile = await getUser({
      client: user.client,
      path: { userId: 'me' },
    });

    expect(refreshedProfile.data.user.status).toBe('ACTIVE');
  });
});

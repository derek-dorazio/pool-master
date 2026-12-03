/**
 * Root admin is read from the user row on each request (#2407, access rule A10), not from the
 * access token's claim, so a demotion takes effect at once on a token that is still valid, and a
 * promotion needs no new sign-in. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const customerUsers = (headers: Record<string, string>) =>
  getApp().inject({ method: 'GET', url: '/api/v1/customers/users', headers });

describe('root admin is read from the user row on each request', () => {
  it('refuses a demoted root admin on a root-admin route at once, with the access token they still hold', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    expect((await customerUsers(admin.headers)).statusCode).toBe(200);

    await getPrisma().user.update({ where: { id: admin.user.id }, data: { isRootAdmin: false } });
    const refused = await customerUsers(admin.headers);

    expect(refused.statusCode).toBe(403);
    expect(refused.json<ErrorEnvelope>().error.code).toBe('ROOT_ADMIN_ACCESS_REQUIRED');
  });

  it('stops a demoted root admin reading a league they are not a member of, with the access token they still hold', async () => {
    const commissioner = await createTestUser({ displayName: 'Other Commissioner' });
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Not Theirs') });
    const leagueId = created.json<LeagueContextResponse>().league.id;
    const admin = await createTestUser({ isRootAdmin: true });
    expect((await getApp().inject({ method: 'GET', url: API_ROUTES.leagues.detail(leagueId), headers: admin.headers })).statusCode).toBe(200);

    await getPrisma().user.update({ where: { id: admin.user.id }, data: { isRootAdmin: false } });
    const refused = await getApp().inject({ method: 'GET', url: API_ROUTES.leagues.detail(leagueId), headers: admin.headers });

    expect(refused.statusCode).toBe(403);
  });

  it('lets a newly promoted root admin onto a root-admin route at once, with no new sign-in', async () => {
    const member = await createTestUser();
    expect((await customerUsers(member.headers)).statusCode).toBe(403);

    await getPrisma().user.update({ where: { id: member.user.id }, data: { isRootAdmin: true } });

    expect((await customerUsers(member.headers)).statusCode).toBe(200);
  });

  it('refuses with 401 an access token whose account was deleted while the token was still valid', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    expect((await customerUsers(admin.headers)).statusCode).toBe(200);

    await getPrisma().user.delete({ where: { id: admin.user.id } });
    const refused = await customerUsers(admin.headers);
    const signedInRoute = await getApp().inject({ method: 'GET', url: API_ROUTES.leagues.list, headers: admin.headers });

    expect([refused.statusCode, signedInRoute.statusCode]).toEqual([401, 401]);
    expect(refused.json<ErrorEnvelope>().error.code).toBe('AUTH_ACCESS_TOKEN_INVALID');
  });
});

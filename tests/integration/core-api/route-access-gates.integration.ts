/**
 * #2825 — the routes that used to authorize only in their handler or service now declare who may
 * reach them on the route: the league read by code and leaving a league are gated to the league's
 * active members, the `/users/:userId` routes to the account's own user (or a root admin where A6
 * allows one), and the public and global-object reads declare their access level. Each case calls
 * the real app, behind the real auth guard, against Postgres.
 */
import type { Response } from 'light-my-request';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
  type TestUserResult,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function createLeague(commissioner: TestUserResult): Promise<{ id: string; leagueCode: string }> {
  const response = await getApp().inject({
    method: 'POST',
    url: '/api/v1/leagues',
    headers: commissioner.headers,
    payload: buildCreateLeaguePayload('Route Access League'),
  });
  expect(response.statusCode).toBe(201);
  const { league } = response.json<{ league: { id: string; leagueCode: string } }>();
  return league;
}

function errorCodeOf(response: Response): string | undefined {
  return response.json<ErrorEnvelope>().error.code;
}

describe('league routes gated to the league\'s members (#2825)', () => {
  let leagueB: { id: string; leagueCode: string };
  let memberOfA: TestUserResult;

  beforeAll(async () => {
    memberOfA = await createTestUser();
    await createLeague(memberOfA);
    leagueB = await createLeague(await createTestUser());
  });

  it('refuses another league\'s member reading a league by its code with 403 LEAGUE_MEMBERSHIP_REQUIRED', async () => {
    const response = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/code/${leagueB.leagueCode}`, headers: memberOfA.headers });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([403, 'LEAGUE_MEMBERSHIP_REQUIRED']);
  });

  it('answers 404 LEAGUE_NOT_FOUND for a code no league has', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/leagues/code/NOSUCHCODE1', headers: memberOfA.headers });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([404, 'LEAGUE_NOT_FOUND']);
  });

  it('refuses another league\'s member leaving a league they are not in with 403, changing no membership', async () => {
    const before = await getPrisma().leagueMembership.findMany({ where: { leagueId: leagueB.id }, orderBy: { id: 'asc' } });

    const response = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/leagues/${leagueB.id}/members/me`,
      headers: withoutJsonBodyHeaders(memberOfA.headers),
    });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([403, 'LEAGUE_MEMBERSHIP_REQUIRED']);
    expect(await getPrisma().leagueMembership.findMany({ where: { leagueId: leagueB.id }, orderBy: { id: 'asc' } })).toEqual(before);
  });

  it('answers a root admin who already left the league and leaves again 400 LEAGUE_MEMBER_ALREADY_INACTIVE: root admins pass the member access, the service refuses the repeat', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await getPrisma().leagueMembership.create({ data: { leagueId: leagueB.id, userId: rootAdmin.user.id, role: 'MEMBER', status: 'INACTIVE' } });

    const response = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/leagues/${leagueB.id}/members/me`,
      headers: withoutJsonBodyHeaders(rootAdmin.headers),
    });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([400, 'LEAGUE_MEMBER_ALREADY_INACTIVE']);
  });
});

describe('user routes gated to the account\'s own user (#2825)', () => {
  let caller: TestUserResult;
  let other: TestUserResult;
  let rootAdmin: TestUserResult;

  beforeAll(async () => {
    caller = await createTestUser();
    other = await createTestUser();
    rootAdmin = await createTestUser({ isRootAdmin: true });
  });

  it.each([
    ['GET', '', undefined, 'USER_READ_FORBIDDEN'],
    ['GET', '/email-preferences', undefined, 'USER_READ_FORBIDDEN'],
    ['GET', '/payments', undefined, 'USER_READ_FORBIDDEN'],
    ['PUT', '/profile', { email: 'taken-over@example.com', firstName: 'Taken', lastName: 'Over', username: 'taken-over' }, 'USER_WRITE_FORBIDDEN'],
    ['POST', '/disable', undefined, 'USER_WRITE_FORBIDDEN'],
  ] as const)('refuses another user calling %s /users/:userId%s with 403 %s, leaving the account as it was', async (method, suffix, payload, code) => {
    const before = await getPrisma().user.findUniqueOrThrow({ where: { id: other.user.id } });

    const response = await getApp().inject({
      method,
      url: `/api/v1/users/${other.user.id}${suffix}`,
      headers: payload === undefined ? withoutJsonBodyHeaders(caller.headers) : caller.headers,
      ...(payload === undefined ? {} : { payload }),
    });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([403, code]);
    expect(await getPrisma().user.findUniqueOrThrow({ where: { id: other.user.id } })).toEqual(before);
  });

  it('lets a root admin read another user, as access rule A6 allows', async () => {
    const response = await getApp().inject({ method: 'GET', url: `/api/v1/users/${other.user.id}`, headers: rootAdmin.headers });

    expect(response.statusCode).toBe(200);
  });

  it('refuses a root admin leaving the site on another user\'s account, which only its own user may do', async () => {
    const response = await getApp().inject({
      method: 'POST',
      url: `/api/v1/users/${other.user.id}/disable`,
      headers: withoutJsonBodyHeaders(rootAdmin.headers),
    });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([403, 'USER_WRITE_FORBIDDEN']);
  });

  it('lets a caller read their own account at /users/me', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/users/me', headers: caller.headers });

    expect([response.statusCode, response.json<{ user: { id: string } }>().user.id]).toEqual([200, caller.user.id]);
  });
});

describe('routes that declare their access level (#2825)', () => {
  it('answers a public invitation preview without a session, refusing an unknown code as missing rather than unauthenticated', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/invitations/NOSUCHINVITE' });

    expect(response.statusCode).not.toBe(401);
  });

  it('refuses a global-object read with no session with 401 AUTH_SESSION_REQUIRED', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/events/00000000-0000-4000-8000-000000000001' });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([401, 'AUTH_SESSION_REQUIRED']);
  });
});

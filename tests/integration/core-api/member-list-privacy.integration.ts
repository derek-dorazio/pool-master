/**
 * A league's member lists show each member by name only. The league roster and the team list
 * used to embed every member's whole account (email, username, account status, root-admin flag,
 * sign-in provider and display settings), so any member could read every other member's email
 * address. A member list now carries `{ id, name }` for each person; a member's own account
 * stays on `/auth/me`.
 */
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse, SendLeagueInvitationsResponse } from '@poolmaster/shared/dto';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** Every key the slim member user may carry. Anything else is another member's account data. */
const MEMBER_USER_KEYS = ['id', 'name'];

describe('member lists show other members by name only', () => {
  let commissionerEmail: string;
  let memberHeaders: Record<string, string>;
  let leagueId: string;

  beforeAll(async () => {
    const commissioner = await createTestUser({ displayName: 'Privacy Commissioner' });
    const member = await createTestUser({ displayName: 'Privacy Member' });
    commissionerEmail = commissioner.user.email;
    memberHeaders = member.headers;

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: commissioner.headers,
      payload: buildCreateLeaguePayload('Privacy League'),
    });
    expect(leagueRes.statusCode).toBe(201);
    leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const inviteRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/leagues/${leagueId}/invitations`,
      headers: commissioner.headers,
      payload: { emails: [member.user.email] },
    });
    expect(inviteRes.statusCode).toBe(201);
    const acceptRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.invitations.accept,
      headers: memberHeaders,
      payload: { inviteCode: inviteRes.json<SendLeagueInvitationsResponse>().sent[0].inviteCode },
    });
    expect(acceptRes.statusCode).toBe(201);
  });

  it('the league member list carries each member as id and name, and no other member\'s email', async () => {
    const res = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/members`, headers: memberHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(commissionerEmail);
    const { members } = res.json<{ members: { user: Record<string, unknown> }[] }>();
    expect(members).toHaveLength(2);
    for (const membership of members) expect(Object.keys(membership.user).sort()).toEqual(MEMBER_USER_KEYS);
    expect(members.map((membership) => String(membership.user['name'])).sort((a, b) => a.localeCompare(b))).toEqual(['Privacy Commissioner', 'Privacy Member']);
  });

  it('the team list carries each owner as id and name, and no other owner\'s email', async () => {
    const res = await getApp().inject({ method: 'GET', url: API_ROUTES.squads.list(leagueId), headers: memberHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(commissionerEmail);
    const { squads } = res.json<{ squads: { members: { user: Record<string, unknown> }[] }[] }>();
    const owners = squads.flatMap((squad) => squad.members);
    expect(owners).toHaveLength(2);
    for (const owner of owners) expect(Object.keys(owner.user).sort()).toEqual(MEMBER_USER_KEYS);
    expect(owners.map((owner) => String(owner.user['name'])).sort((a, b) => a.localeCompare(b))).toEqual(['Privacy Commissioner', 'Privacy Member']);
  });
});

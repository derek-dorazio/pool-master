/**
 * An invitation's expiry is worked out by the API from its expiresAt, never stored (#2411): a late
 * invitation nobody tried reads EXPIRED in the list and the preview and is refused on accept, for
 * league invitations and team-owner invitations alike. Only a one-person emailed invite records who
 * accepted it; a shared join link keeps no acceptor. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type {
  ErrorEnvelope,
  InvitationPreviewResponse,
  LeagueContextResponse,
  ListLeagueInvitationsResponse,
  TeamOwnerInvitationListResponse,
  TeamOwnerInvitationPreviewResponse,
} from '@poolmaster/shared/dto';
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

const PAST = new Date(Date.now() - 60_000);
const code = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** A league of a commissioner of its own, and the commissioner's team. */
async function leagueWithCommissioner() {
  const commissioner = await createTestUser({ displayName: 'Expiry Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Expiry League') });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

const acceptLeague = (headers: Record<string, string>, inviteCode: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode } });

describe('a league invitation past its expiry', () => {
  it('lists and previews as EXPIRED, is refused on accept with LEAGUE_INVITATION_EXPIRED, and stays stored as PENDING', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner();
    const invitee = await createTestUser({ displayName: 'Late Invitee' });
    const late = await getPrisma().leagueInvitation.create({
      data: { leagueId, email: invitee.user.email, inviteCode: code('LATE'), inviteType: 'EMAIL', maxUses: 1, invitedBy: commissioner.user.id, expiresAt: PAST },
    });

    const listed = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/invitations`, headers: commissioner.headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json<ListLeagueInvitationsResponse>().invitations.find((row) => row.id === late.id)?.status).toBe('EXPIRED');

    const preview = await getApp().inject({ method: 'GET', url: `/api/v1/invitations/${late.inviteCode}` });
    expect(preview.json<InvitationPreviewResponse>().invitation.status).toBe('EXPIRED');

    const refused = await acceptLeague(invitee.headers, late.inviteCode);
    expect(refused.statusCode).toBe(400);
    expect(refused.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_EXPIRED');
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: invitee.user.id } })).resolves.toBe(0);
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: late.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'PENDING' });
  });

  it('lists and previews a join link before its expiry as ACTIVE, and says it can be accepted', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner();
    const link = await getPrisma().leagueInvitation.create({
      data: { leagueId, inviteCode: code('OPEN'), inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });

    const listed = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/invitations`, headers: commissioner.headers });
    expect(listed.json<ListLeagueInvitationsResponse>().invitations.find((row) => row.id === link.id)).toMatchObject({ status: 'ACTIVE', canAccept: true, canResend: false, canRevoke: true });
    const preview = await getApp().inject({ method: 'GET', url: `/api/v1/invitations/${link.inviteCode}` });
    expect(preview.json<InvitationPreviewResponse>().invitation).toMatchObject({ status: 'ACTIVE', canAccept: true });
  });
});

describe('a team-owner invitation past its expiry', () => {
  it('lists and previews as EXPIRED, is refused on accept with SQUAD_OWNER_INVITATION_EXPIRED, and stays stored as PENDING', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const invitee = await createTestUser({ displayName: 'Late Owner' });
    const late = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId, email: invitee.user.email, inviteCode: code('OWNR'), invitedBy: commissioner.user.id, expiresAt: PAST },
    });

    const listed = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/squads/owner-invitations`, headers: commissioner.headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json<TeamOwnerInvitationListResponse>().invitations.find((row) => row.id === late.id)?.status).toBe('EXPIRED');

    const preview = await getApp().inject({ method: 'GET', url: `/api/v1/team-invitations/${late.inviteCode}` });
    expect(preview.json<TeamOwnerInvitationPreviewResponse>().invitation.status).toBe('EXPIRED');

    const refused = await getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: invitee.headers, payload: { inviteCode: late.inviteCode } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_INVITATION_EXPIRED');
    await expect(getPrisma().squadOwnerInvitation.findUniqueOrThrow({ where: { id: late.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'PENDING' });
  });
});

describe('who accepted an invitation', () => {
  it('leaves acceptedBy and acceptedAt empty when someone joins through a shared link, while counting the use', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner();
    const joiner = await createTestUser({ displayName: 'Link Joiner' });
    const link = await getPrisma().leagueInvitation.create({
      data: { leagueId, inviteCode: code('LINK'), inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id },
    });

    expect((await acceptLeague(joiner.headers, link.inviteCode)).statusCode).toBe(201);

    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: link.id }, select: { acceptedBy: true, acceptedAt: true, currentUses: true } }))
      .resolves.toEqual({ acceptedBy: null, acceptedAt: null, currentUses: 1 });
  });

  it('records who accepted an emailed invite, and when', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner();
    const invitee = await createTestUser({ displayName: 'Email Joiner' });
    const emailed = await getPrisma().leagueInvitation.create({
      data: { leagueId, email: invitee.user.email, inviteCode: code('MAIL'), inviteType: 'EMAIL', maxUses: 1, invitedBy: commissioner.user.id },
    });

    expect((await acceptLeague(invitee.headers, emailed.inviteCode)).statusCode).toBe(201);

    const row = await getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: emailed.id }, select: { acceptedBy: true, acceptedAt: true, status: true } });
    expect(row.acceptedBy).toBe(invitee.user.id);
    expect(row.acceptedAt).toBeInstanceOf(Date);
    expect(row.status).toBe('ACCEPTED');
  });
});

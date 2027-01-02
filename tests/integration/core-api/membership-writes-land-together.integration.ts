/**
 * The changes that once each opened a transaction of their own (leaving a league, ending a team,
 * removing or replacing an owner, seating an invited owner, a paste of email invites, an email
 * change, a league's custom points) now write through the request's one unit of work (#3005). Each
 * is shown here through its real route against real Postgres: the database refuses a later write
 * of the change, and the earlier ones did not stick.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse, SendLeagueInvitationsResponse } from '@poolmaster/shared/dto';
import { ALL_CONTESTS_PROFILE } from '../../support/points-profiles';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  TEST_USER_PASSWORD,
} from '../helpers';
import { whileTableRefuses } from '../refused-writes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league of a commissioner of its own, and the commissioner's team. */
async function leagueWithCommissioner(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

/** A member of the league who owns a team of their own in it. */
async function memberWithTeam(leagueId: string, label: string) {
  const member = await createTestUser({ displayName: label });
  const joinedAt = new Date();
  await getPrisma().leagueMembership.create({ data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt } });
  const squad = await getPrisma().squad.create({ data: { leagueId, createdBy: member.user.id, name: `${label} ${randomUUID().slice(0, 8)}` } });
  await getPrisma().squadMembership.create({ data: { leagueId, squadId: squad.id, userId: member.user.id, status: 'ACTIVE', joinedAt } });
  return { member, squadId: squad.id };
}

/** A second owner seated on `squadId`. */
async function coOwnerOf(leagueId: string, squadId: string, label: string) {
  const coOwner = await createTestUser({ displayName: label });
  const joinedAt = new Date();
  await getPrisma().leagueMembership.create({ data: { leagueId, userId: coOwner.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt } });
  await getPrisma().squadMembership.create({ data: { leagueId, squadId, userId: coOwner.user.id, status: 'ACTIVE', joinedAt } });
  return coOwner;
}

async function pendingOwnerInvitation(leagueId: string, squadId: string, invitedBy: string, email = `owner-${randomUUID().slice(0, 8)}@integration.test`) {
  return getPrisma().squadOwnerInvitation.create({
    data: { leagueId, squadId, email, inviteCode: `LAND${randomUUID().replace(/-/g, '').slice(0, 12)}`, invitedBy, expiresAt: new Date(Date.now() + 86_400_000) },
  });
}

/** Where one person stands in a league: their membership, their seats, and the teams' statuses. */
async function standingOf(leagueId: string, userId: string, squadId: string) {
  const prisma = getPrisma();
  return {
    membership: (await prisma.leagueMembership.findFirst({ where: { leagueId, userId }, select: { status: true } }))?.status ?? null,
    seat: (await prisma.squadMembership.findFirst({ where: { squadId, userId }, select: { status: true } }))?.status ?? null,
    team: (await prisma.squad.findUniqueOrThrow({ where: { id: squadId }, select: { status: true } })).status,
    invitations: (await prisma.squadOwnerInvitation.findMany({ where: { squadId }, select: { status: true }, orderBy: { id: 'asc' } })).map((row) => row.status),
  };
}

const STILL_IN = { membership: 'ACTIVE', seat: 'ACTIVE', team: 'ACTIVE', invitations: ['PENDING'] };

describe('ending a membership or a team lands whole or not at all', () => {
  it('leaves a member in the league, on their active team, with its invitation pending when revoking the invitation is refused as they leave', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Leave Whole');
    const { member, squadId } = await memberWithTeam(leagueId, 'Leaving Member');
    await pendingOwnerInvitation(leagueId, squadId, commissioner.user.id);

    const refused = await whileTableRefuses(getPrisma(), 'squad_owner_invitations', 'UPDATE', () =>
      getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}/members/me`, headers: member.headers, payload: {} }));

    expect(refused.statusCode).toBe(500);
    await expect(standingOf(leagueId, member.user.id, squadId)).resolves.toEqual(STILL_IN);
  });

  it('leaves a team active, its owner in the league and its invitation pending when revoking the invitation is refused as the team is inactivated', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Inactivate Whole');
    const { member, squadId } = await memberWithTeam(leagueId, 'Ending Team');
    await pendingOwnerInvitation(leagueId, squadId, commissioner.user.id);

    const refused = await whileTableRefuses(getPrisma(), 'squad_owner_invitations', 'UPDATE', () =>
      getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/inactivate`, headers: commissioner.headers, payload: {} }));

    expect(refused.statusCode).toBe(500);
    await expect(standingOf(leagueId, member.user.id, squadId)).resolves.toEqual(STILL_IN);
  });

  it('keeps a removed co-owner in the league when ending their seat on the team is refused', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Remove Owner Whole');
    const coOwner = await coOwnerOf(leagueId, squadId, 'Removed Co-owner');

    const refused = await whileTableRefuses(getPrisma(), 'squad_memberships', 'UPDATE', () =>
      getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/members/${coOwner.user.id}`, headers: commissioner.headers, payload: {} }));

    expect(refused.statusCode).toBe(500);
    await expect(standingOf(leagueId, coOwner.user.id, squadId)).resolves.toMatchObject({ membership: 'ACTIVE', seat: 'ACTIVE' });
  });

  it('records no invitation for a replacement when ending the replaced owner\'s league membership is refused', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Replace Whole');
    const outgoing = await coOwnerOf(leagueId, squadId, 'Outgoing Owner');
    const email = `replacement-${randomUUID().slice(0, 8)}@integration.test`;

    const refused = await whileTableRefuses(getPrisma(), 'league_memberships', 'UPDATE', () =>
      getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/owners/${outgoing.user.id}/replace`, headers: commissioner.headers, payload: { email } }));

    expect(refused.statusCode).toBe(500);
    await expect(getPrisma().squadOwnerInvitation.count({ where: { leagueId, email } })).resolves.toBe(0);
    await expect(standingOf(leagueId, outgoing.user.id, squadId)).resolves.toMatchObject({ membership: 'ACTIVE', seat: 'ACTIVE' });
  });
});

describe('seating an invited owner lands whole or not at all', () => {
  const joinedJobs = (leagueId: string) => getPrisma().backgroundJob.count({ where: { payload: { path: ['leagueId'], equals: leagueId } } });

  it('leaves an existing account out of the league and off the team, with nothing queued to tell the commissioners, when its invitation cannot be recorded', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Invite Account Whole');
    const invited = await createTestUser({ displayName: 'Invited Account' });
    const jobsBefore = await joinedJobs(leagueId);

    const refused = await whileTableRefuses(getPrisma(), 'squad_owner_invitations', 'INSERT', () =>
      getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`, headers: commissioner.headers, payload: { email: invited.user.email } }));

    expect(refused.statusCode).toBe(500);
    await expect(standingOf(leagueId, invited.user.id, squadId)).resolves.toMatchObject({ membership: null, seat: null });
    await expect(joinedJobs(leagueId)).resolves.toBe(jobsBefore);
    await expect(getPrisma().emailMessage.count({ where: { leagueId, recipientEmail: invited.user.email } })).resolves.toBe(0);
  });

  it('leaves the accepting user out of the league and off the team, with the invitation still pending, when marking it accepted is refused', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner('Accept Whole');
    const invitee = await createTestUser({ displayName: 'Accepting Invitee' });
    const { inviteCode } = await pendingOwnerInvitation(leagueId, squadId, commissioner.user.id, invitee.user.email);

    const refused = await whileTableRefuses(getPrisma(), 'squad_owner_invitations', 'UPDATE', () =>
      getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: invitee.headers, payload: { inviteCode } }));

    expect(refused.statusCode).toBe(500);
    await expect(standingOf(leagueId, invitee.user.id, squadId)).resolves.toEqual({ membership: null, seat: null, team: 'ACTIVE', invitations: ['PENDING'] });
  });
});

describe('a change and the email about it land whole or not at all', () => {
  it('creates none of a paste\'s invitations when their emails cannot be queued, so the same paste again invites and emails everyone', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Paste Whole');
    const emails = [`ann-${randomUUID().slice(0, 8)}@integration.test`, `ben-${randomUUID().slice(0, 8)}@integration.test`].sort();
    const paste = () => getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/invitations`, headers: commissioner.headers, payload: { emails } });

    const refused = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', paste);

    expect(refused.statusCode).toBe(500);
    await expect(getPrisma().leagueInvitation.count({ where: { leagueId, email: { in: emails } } })).resolves.toBe(0);

    const again = await paste();

    expect(again.statusCode).toBe(201);
    expect(again.json<SendLeagueInvitationsResponse>().skippedDuplicates).toEqual([]);
    const invitations = await getPrisma().leagueInvitation.findMany({ where: { leagueId, email: { in: emails } }, orderBy: { email: 'asc' } });
    expect(invitations.map((row) => row.email)).toEqual(emails);
    const queued = await getPrisma().emailMessage.findMany({ where: { leagueId, recipientEmail: { in: emails } }, orderBy: { recipientEmail: 'asc' } });
    expect(queued.map((row) => [row.recipientEmail, row.invitationId, row.templateKey]))
      .toEqual(invitations.map((row) => [row.email, row.id, 'LEAGUE_MEMBER_INVITE']));
  });

  it('keeps the old address when the undo link for an email change cannot be stored', async () => {
    const account = await createTestUser({ displayName: 'Address Changer' });
    const newEmail = `changed-${randomUUID().slice(0, 8)}@integration.test`;

    const refused = await whileTableRefuses(getPrisma(), 'email_change_undo_tokens', 'INSERT', () =>
      getApp().inject({ method: 'PUT', url: API_ROUTES.users.profile('me'), headers: account.headers, payload: { email: newEmail, currentPassword: TEST_USER_PASSWORD, firstName: 'Address', lastName: 'Changer' } }));

    expect(refused.statusCode).toBe(500);
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: account.user.id }, select: { email: true } })).resolves.toEqual({ email: account.user.email });
    await expect(getPrisma().emailMessage.count({ where: { recipientEmail: account.user.email, templateKey: 'EMAIL_CHANGED' } })).resolves.toBe(0);
  });
});

describe('a league\'s own custom points land with the league row naming them, or not at all', () => {
  it('leaves no points profile of the league behind when the league row cannot be written', async () => {
    const { commissioner, leagueId } = await leagueWithCommissioner('Custom Points Whole');
    await getPrisma().league.update({ where: { id: leagueId }, data: { plan: 'PREMIUM' } });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: leagueId }, select: { platformPointsProfileId: true } });

    const refused = await whileTableRefuses(getPrisma(), 'leagues', 'UPDATE', () =>
      getApp().inject({
        method: 'PUT',
        url: `/api/v1/leagues/${leagueId}/championship-settings`,
        headers: commissioner.headers,
        payload: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: 'Whole Cup', platformPointsProfileId: null, customPoints: [{ place: 1, points: 8 }, { place: 2, points: 4 }], platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
      }));

    expect(refused.statusCode).toBe(500);
    await expect(getPrisma().platformPointsProfile.count({ where: { ownerLeagueId: leagueId } })).resolves.toBe(0);
    await expect(getPrisma().league.findUniqueOrThrow({ where: { id: leagueId }, select: { platformPointsProfileId: true } })).resolves.toEqual(before);
  });
});

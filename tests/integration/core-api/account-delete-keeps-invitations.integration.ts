/**
 * Deleting an account keeps the invitations it sent or last used (#2406): the sender and the
 * accepter are cleared, so a shared join link and a still-pending email invitation keep working
 * for everyone else. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse } from '@poolmaster/shared/dto';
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

const inviteCode = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;

async function leagueOfItsOwn() {
  const commissioner = await createTestUser({ displayName: 'Keeper Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Keeper League') });
  expect(created.statusCode).toBe(201);
  return { commissioner, leagueId: created.json<LeagueContextResponse>().league.id };
}

/** Deletes an account that belongs to no league, as a root admin does: made inactive, then deleted. */
async function deleteAccount(userId: string, email: string) {
  const admin = await createTestUser({ isRootAdmin: true });
  await getPrisma().user.update({ where: { id: userId }, data: { status: 'INACTIVE' } });
  const deleted = await getApp().inject({ method: 'DELETE', url: `/api/v1/users/${userId}`, headers: admin.headers, payload: { email } });
  expect(deleted.statusCode).toBe(200);
}

const accept = (headers: Record<string, string>, code: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode: code } });

describe('deleting an account keeps the invitations it sent or used', () => {
  it('keeps a shared join link usable after the last person to use it deletes their account, clearing who used it', async () => {
    const { commissioner, leagueId } = await leagueOfItsOwn();
    const lastUser = await createTestUser({ displayName: 'Gone Joiner' });
    const link = await getPrisma().leagueInvitation.create({
      data: { leagueId, inviteCode: inviteCode('KEEP'), inviteType: 'LINK', maxUses: 0, currentUses: 1, invitedBy: commissioner.user.id, acceptedBy: lastUser.user.id, acceptedAt: new Date() },
    });

    await deleteAccount(lastUser.user.id, lastUser.user.email);

    await expect(getPrisma().leagueInvitation.findUnique({ where: { id: link.id }, select: { acceptedBy: true, status: true } }))
      .resolves.toEqual({ acceptedBy: null, status: 'PENDING' });
    const next = await createTestUser({ displayName: 'Next Joiner' });
    expect((await accept(next.headers, link.inviteCode)).statusCode).toBe(201);
  });

  it('keeps a pending email invitation acceptable after its sender deletes their account, naming no sender', async () => {
    const { leagueId } = await leagueOfItsOwn();
    const sender = await createTestUser({ displayName: 'Former Commissioner' });
    const invitee = await createTestUser({ displayName: 'Still Invited' });
    const emailed = await getPrisma().leagueInvitation.create({
      data: { leagueId, email: invitee.user.email, inviteCode: inviteCode('SENT'), inviteType: 'EMAIL', maxUses: 1, invitedBy: sender.user.id },
    });

    await deleteAccount(sender.user.id, sender.user.email);

    await expect(getPrisma().leagueInvitation.findUnique({ where: { id: emailed.id }, select: { invitedBy: true, status: true } }))
      .resolves.toEqual({ invitedBy: null, status: 'PENDING' });
    expect((await accept(invitee.headers, emailed.inviteCode)).statusCode).toBe(201);
  });

  it('keeps a pending team owner invitation acceptable after its sender deletes their account, naming no sender', async () => {
    const { commissioner, leagueId } = await leagueOfItsOwn();
    const sender = await createTestUser({ displayName: 'Former Owner' });
    const squad = await getPrisma().squad.create({ data: { leagueId, createdBy: commissioner.user.id, name: 'Kept Invite Team' } });
    const email = `owner-${randomUUID()}@integration.test`;
    const ownerInvite = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId: squad.id, email, inviteCode: inviteCode('OWNR'), invitedBy: sender.user.id },
    });

    await deleteAccount(sender.user.id, sender.user.email);

    await expect(getPrisma().squadOwnerInvitation.findUnique({ where: { id: ownerInvite.id }, select: { invitedBy: true, status: true } }))
      .resolves.toEqual({ invitedBy: null, status: 'PENDING' });
    // The invitee can still take it up, registering with the address it was sent to.
    const registered = await getApp().inject({
      method: 'POST',
      url: '/api/v1/team-invitations/register',
      payload: { inviteCode: ownerInvite.inviteCode, username: `kept-${randomUUID().slice(0, 8)}`, password: 'CorrectHorse9', firstName: 'Kept', lastName: 'Owner' },
    });
    expect(registered.statusCode).toBe(201);
    const owner = await getPrisma().user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    await expect(getPrisma().squadMembership.count({ where: { squadId: squad.id, userId: owner.id } })).resolves.toBe(1);
  });
});

/**
 * The league invitation repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { InvitationStatus, InviteType } from '@poolmaster/shared/domain';
import { PrismaLeagueInvitationRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaLeagueInvitationRepository', () => {
  function linkInvitation(leagueId: string, invitedBy: string, maxUses: number) {
    return {
      leagueId,
      inviteCode: `LI-${randomUUID()}`,
      inviteType: InviteType.LINK,
      status: InvitationStatus.PENDING,
      maxUses,
      currentUses: 0,
      invitedBy,
    };
  }

  it('creates an invitation with the fields given and reads it back by code', async () => {
    const { league, commissioner } = await createLeague('League Invites');
    const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['create', 'createMany', 'recordUse', 'revokePending', 'renewPending']);

    const created = await repo.create({ ...linkInvitation(league.id, commissioner.id, 5), email: 'invited@integration.test' });

    expect(created).toMatchObject({ leagueId: league.id, email: 'invited@integration.test', inviteType: InviteType.LINK, status: InvitationStatus.PENDING, maxUses: 5, currentUses: 0, invitedBy: commissioner.id });
    await expect(repo.findByCode(created.inviteCode)).resolves.toEqual(created);
  });

  it('revokes a pending invitation and leaves another alone, and answers null for one already accepted or revoked without changing it', async () => {
    const { league, commissioner } = await createLeague('Invite Revokes');
    const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['create', 'createMany', 'recordUse', 'revokePending', 'renewPending']);
    const edited = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const untouched = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const used = await repo.create(linkInvitation(league.id, commissioner.id, 1));
    await repo.recordUse(used, null);

    const revoked = await repo.revokePending(edited.id);

    expect(revoked).toMatchObject({ id: edited.id, status: InvitationStatus.REVOKED, inviteCode: edited.inviteCode, maxUses: 5, currentUses: 0 });
    await expect(repo.findById(untouched.id)).resolves.toMatchObject({ status: InvitationStatus.PENDING });
    await expect(repo.revokePending(edited.id)).resolves.toBeNull();
    await expect(repo.revokePending(used.id)).resolves.toBeNull();
    await expect(repo.findById(used.id)).resolves.toMatchObject({ status: InvitationStatus.ACCEPTED });
  });

  it('[leaves-others] renews a pending invitation\'s code and expiry only (PrismaLeagueInvitationRepository.renewPending), answers null for one no longer pending without changing it, and leaves another pending one alone', async () => {
    const { league, commissioner } = await createLeague('Invite Renews');
    const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['create', 'createMany', 'recordUse', 'revokePending', 'renewPending']);
    const pending = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const revoked = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    await repo.revokePending(revoked.id);
    const neighbour = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const terms = { inviteCode: `RENEW${league.id.slice(0, 7)}`, expiresAt: new Date('2030-01-01T00:00:00.000Z') };

    await expect(repo.renewPending(pending.id, terms)).resolves.toMatchObject({ id: pending.id, status: InvitationStatus.PENDING, maxUses: 5, ...terms });
    await expect(repo.renewPending(revoked.id, { ...terms, inviteCode: `RENEX${league.id.slice(0, 7)}` })).resolves.toBeNull();
    await expect(repo.findById(revoked.id)).resolves.toMatchObject({ status: InvitationStatus.REVOKED, inviteCode: revoked.inviteCode });
    await expect(repo.findById(neighbour.id)).resolves.toMatchObject({ status: InvitationStatus.PENDING, inviteCode: neighbour.inviteCode, expiresAt: neighbour.expiresAt });
  });

  it('counts a use given a stale copy of the invitation by reading the row again, and refuses one once the reread shows it used up', async () => {
    const { league, commissioner } = await createLeague('Invite Uses');
    const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['create', 'createMany', 'recordUse', 'revokePending', 'renewPending']);
    const open = await repo.create(linkInvitation(league.id, commissioner.id, 3));
    const nearlyUsed = await repo.create(linkInvitation(league.id, commissioner.id, 1));
    // Another taker's use, committed after these copies were read.
    await getPrisma().leagueInvitation.update({ where: { id: open.id }, data: { currentUses: 1 } });
    await getPrisma().leagueInvitation.update({ where: { id: nearlyUsed.id }, data: { currentUses: 1, status: InvitationStatus.ACCEPTED } });

    const counted = await repo.recordUse(open, null);
    const refused = await repo.recordUse(nearlyUsed, null);

    expect(counted).toMatchObject({ id: open.id, currentUses: 2, status: InvitationStatus.PENDING });
    expect(refused).toBeNull();
    await expect(repo.findById(nearlyUsed.id)).resolves.toMatchObject({ currentUses: 1 });
  });
});

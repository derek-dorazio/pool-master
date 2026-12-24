/**
 * The team-owner invitation repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { SquadOwnerInvitationStatus, type SquadOwnerInvitationCreatedIn } from '@poolmaster/shared/domain';
import { PrismaSquadOwnerInvitationRepository } from '../../../packages/core-api/src/adapters';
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

describe('PrismaSquadOwnerInvitationRepository', () => {
  async function seedSquad() {
    const { league, commissioner } = await createLeague('Owner Invites');
    const other = await createLeague('Other Owner Invites');
    const squad = await getPrisma().squad.create({ data: { leagueId: league.id, name: 'Invite Team', createdBy: commissioner.id } });
    const otherSquad = await getPrisma().squad.create({ data: { leagueId: other.league.id, name: 'Other Invite Team', createdBy: other.commissioner.id } });
    return { league, commissioner, squad, other, otherSquad };
  }

  function invitationTo(leagueId: string, squadId: string, invitedBy: string, email: string, status: SquadOwnerInvitationCreatedIn = SquadOwnerInvitationStatus.PENDING) {
    return { leagueId, squadId, email, inviteCode: `SOI-${randomUUID()}`, status, invitedBy };
  }

  it('creates an invitation with the fields given, its optional dates unset, and reads it back by id', async () => {
    const { league, commissioner, squad } = await seedSquad();
    const repo = eachCallAsWriteRoute(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), ['create', 'revokePending', 'acceptPending']);
    const expiresAt = new Date('2031-01-01T00:00:00Z');

    const created = await repo.create({ ...invitationTo(league.id, squad.id, commissioner.id, 'new-owner@integration.test'), expiresAt });

    expect(created).toMatchObject({ leagueId: league.id, squadId: squad.id, email: 'new-owner@integration.test', status: SquadOwnerInvitationStatus.PENDING, invitedBy: commissioner.id, expiresAt });
    expect(created.acceptedAt).toBeUndefined();
    await expect(repo.findById(created.id)).resolves.toEqual(created);
  });

  it('lists a league\'s invitations newest first, leaving out another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = eachCallAsWriteRoute(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), ['create', 'revokePending', 'acceptPending']);
    const older = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'older@integration.test'));
    await getPrisma().squadOwnerInvitation.update({ where: { id: older.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    const newer = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'newer@integration.test'));
    await repo.revokePending(newer.id);
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'elsewhere@integration.test'));

    const listed = await repo.findByLeague(league.id);

    expect(listed.map((invitation) => invitation.id)).toEqual([newer.id, older.id]);
  });

  // A league holds one pending invitation per email (#2870), so there is one to find.
  it('finds the pending invitation for an email in the league, leaving out a newer revoked one, another email and another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = eachCallAsWriteRoute(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), ['create', 'revokePending', 'acceptPending']);
    const email = 'pending-owner@integration.test';
    // The revoked one is revoked before the pending one is created: one pending per email.
    const revoked = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await repo.revokePending(revoked.id);
    const pending = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await getPrisma().squadOwnerInvitation.update({ where: { id: pending.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'only-elsewhere@integration.test'));

    await expect(repo.findPendingByLeagueAndEmail(league.id, email)).resolves.toMatchObject({ id: pending.id });
    await expect(repo.findPendingByLeagueAndEmail(league.id, 'only-elsewhere@integration.test')).resolves.toBeNull();
    await expect(repo.findPendingByLeagueAndEmail(other.league.id, email)).resolves.toBeNull();
  });

  it('[leaves-others] revokes a pending invitation (PrismaSquadOwnerInvitationRepository.moveStatus) and leaves another alone, and answers null for one already accepted without changing it', async () => {
    const { league, commissioner, squad } = await seedSquad();
    const repo = eachCallAsWriteRoute(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), ['create', 'revokePending', 'acceptPending']);
    const pending = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'revoke-me@integration.test'));
    const untouched = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'leave-me@integration.test'));
    const accepted = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'accepted@integration.test', SquadOwnerInvitationStatus.ACCEPTED));

    await expect(repo.revokePending(pending.id)).resolves.toMatchObject({ id: pending.id, status: SquadOwnerInvitationStatus.REVOKED });
    await expect(repo.findById(untouched.id)).resolves.toMatchObject({ status: SquadOwnerInvitationStatus.PENDING });
    await expect(repo.revokePending(pending.id)).resolves.toBeNull();
    await expect(repo.revokePending(accepted.id)).resolves.toBeNull();
    await expect(repo.findById(accepted.id)).resolves.toMatchObject({ status: SquadOwnerInvitationStatus.ACCEPTED });
  });

  it('accepts a pending invitation recording who and when, and answers null for one already revoked without changing it', async () => {
    const { league, commissioner, squad } = await seedSquad();
    const repo = eachCallAsWriteRoute(new PrismaSquadOwnerInvitationRepository(getAppPrisma()), ['create', 'revokePending', 'acceptPending']);
    const pending = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'accept-me@integration.test'));
    const revoked = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'gone@integration.test'));
    await repo.revokePending(revoked.id);
    const acceptance = { acceptedBy: commissioner.id, acceptedAt: new Date('2026-12-01T00:00:00Z') };

    await expect(repo.acceptPending(pending.id, acceptance)).resolves.toMatchObject({ id: pending.id, status: SquadOwnerInvitationStatus.ACCEPTED, ...acceptance });
    await expect(repo.acceptPending(revoked.id, acceptance)).resolves.toBeNull();
    await expect(repo.findById(revoked.id)).resolves.toMatchObject({ status: SquadOwnerInvitationStatus.REVOKED, acceptedBy: undefined });
  });
});

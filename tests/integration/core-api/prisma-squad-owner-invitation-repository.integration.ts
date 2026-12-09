/**
 * The team-owner invitation repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { SquadOwnerInvitationStatus } from '@poolmaster/shared/domain';
import { PrismaSquadOwnerInvitationRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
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

  function invitationTo(leagueId: string, squadId: string, invitedBy: string, email: string, status: SquadOwnerInvitationStatus = SquadOwnerInvitationStatus.PENDING) {
    return { leagueId, squadId, email, inviteCode: `SOI-${randomUUID()}`, status, invitedBy };
  }

  it('creates an invitation with the fields given, its optional dates unset, and reads it back by id', async () => {
    const { league, commissioner, squad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const expiresAt = new Date('2031-01-01T00:00:00Z');

    const created = await repo.create({ ...invitationTo(league.id, squad.id, commissioner.id, 'new-owner@integration.test'), expiresAt });

    expect(created).toMatchObject({ leagueId: league.id, squadId: squad.id, email: 'new-owner@integration.test', status: SquadOwnerInvitationStatus.PENDING, invitedBy: commissioner.id, expiresAt });
    expect(created.acceptedAt).toBeUndefined();
    await expect(repo.findById(created.id)).resolves.toEqual(created);
  });

  it('lists a league\'s invitations newest first, leaving out another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const older = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'older@integration.test'));
    await getPrisma().squadOwnerInvitation.update({ where: { id: older.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    const newer = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'newer@integration.test', SquadOwnerInvitationStatus.REVOKED));
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'elsewhere@integration.test'));

    const listed = await repo.findByLeague(league.id);

    expect(listed.map((invitation) => invitation.id)).toEqual([newer.id, older.id]);
  });

  it('finds the newest pending invitation for an email in the league, leaving out a revoked one, another email and another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const email = 'pending-owner@integration.test';
    const older = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await getPrisma().squadOwnerInvitation.update({ where: { id: older.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    const newest = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await repo.create(invitationTo(league.id, squad.id, commissioner.id, email, SquadOwnerInvitationStatus.REVOKED));
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'only-elsewhere@integration.test'));

    await expect(repo.findPendingByLeagueAndEmail(league.id, email)).resolves.toMatchObject({ id: newest.id });
    await expect(repo.findPendingByLeagueAndEmail(league.id, 'only-elsewhere@integration.test')).resolves.toBeNull();
    await expect(repo.findPendingByLeagueAndEmail(other.league.id, email)).resolves.toBeNull();
  });
});

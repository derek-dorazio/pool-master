/**
 * The league invitation repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { InvitationStatus, InviteType } from '@poolmaster/shared/domain';
import { PrismaLeagueInvitationRepository } from '../../../packages/core-api/src/adapters';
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
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());

    const created = await repo.create({ ...linkInvitation(league.id, commissioner.id, 5), email: 'invited@integration.test' });

    expect(created).toMatchObject({ leagueId: league.id, email: 'invited@integration.test', inviteType: InviteType.LINK, status: InvitationStatus.PENDING, maxUses: 5, currentUses: 0, invitedBy: commissioner.id });
    await expect(repo.findByCode(created.inviteCode)).resolves.toEqual(created);
  });

  it('changes only the fields an update names on the one invitation, leaving another alone', async () => {
    const { league, commissioner } = await createLeague('Invite Edits');
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());
    const edited = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const untouched = await repo.create(linkInvitation(league.id, commissioner.id, 5));

    const revoked = await repo.update(edited.id, { status: InvitationStatus.REVOKED });

    expect(revoked).toMatchObject({ id: edited.id, status: InvitationStatus.REVOKED, inviteCode: edited.inviteCode, maxUses: 5, currentUses: 0 });
    await expect(repo.findById(untouched.id)).resolves.toMatchObject({ status: InvitationStatus.PENDING });
  });

  it('counts a use given a stale copy of the invitation by reading the row again, and refuses one once the reread shows it used up', async () => {
    const { league, commissioner } = await createLeague('Invite Uses');
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());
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

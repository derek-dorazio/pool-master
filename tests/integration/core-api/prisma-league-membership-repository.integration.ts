/**
 * The league membership repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { PrismaLeagueMembershipRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, setupIntegrationTests, teardownIntegrationTests, leagueMembershipCache } from '../helpers';
import { addMember, createLeague } from '../league-fixture';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaLeagueMembershipRepository.findByLeagues', () => {
  it('[every-role] reads the leagues\' active memberships whatever their role, leaving out a removed member and another league', async () => {
    const { league, commissioner } = await createLeague('Roles');
    const other = await createLeague('Other Roles');
    const member = await createTestUser();
    const removed = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);
    await addMember(league.id, removed.user.id, LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE);

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).findByLeagues([league.id]);

    expect(rows.map((row) => row.userId).sort()).toEqual([commissioner.id, member.user.id].sort());
    expect(rows.some((row) => row.userId === other.commissioner.id)).toBe(false);
  });

  it('[named-roles] reads only the active memberships holding a named role, leaving out a plain member', async () => {
    const { league, commissioner } = await createLeague('Named Roles');
    const member = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).findByLeagues([league.id], [LeagueRole.COMMISSIONER]);

    expect(rows.map((row) => row.userId)).toEqual([commissioner.id]);
  });
});

describe('PrismaLeagueMembershipRepository named changes', () => {
  async function seedMember(status: LeagueMembershipStatus) {
    const { league } = await createLeague('Named Changes');
    const user = await createTestUser();
    const row = await addMember(league.id, user.user.id, LeagueRole.MEMBER, status);
    return { league, user, row };
  }

  it('changes only the role of the membership named, leaving its status and another member alone', async () => {
    const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
    const other = await createTestUser();
    const otherRow = await addMember(league.id, other.user.id, LeagueRole.MEMBER);
    const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const changed = await repo.changeRole(row.id, LeagueRole.COMMISSIONER);

    expect(changed).toMatchObject({ id: row.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    await expect(getAppPrisma().leagueMembership.findUniqueOrThrow({ where: { id: otherRow.id } })).resolves.toMatchObject({ role: LeagueRole.MEMBER });
  });

  it('rejoins an inactive member as a plain member from the date given', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.INACTIVE);
    const joinedAt = new Date('2026-12-01T00:00:00Z');

    const rejoined = await new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).rejoinAsMember(row.id, joinedAt);

    expect(rejoined).toMatchObject({ id: row.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt });
  });

  it('answers null and leaves the row alone when asked to rejoin a membership that is already active', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.ACTIVE);

    await expect(new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).rejoinAsMember(row.id, new Date('2026-12-01T00:00:00Z'))).resolves.toBeNull();

    await expect(getAppPrisma().leagueMembership.findUniqueOrThrow({ where: { id: row.id } })).resolves.toMatchObject({ joinedAt: row.joinedAt });
  });

  it('inactivates an active membership, and answers null for one already inactive', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.ACTIVE);
    const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    await expect(repo.inactivate(row.id)).resolves.toMatchObject({ id: row.id, status: LeagueMembershipStatus.INACTIVE });
    await expect(repo.inactivate(row.id)).resolves.toBeNull();
  });
});

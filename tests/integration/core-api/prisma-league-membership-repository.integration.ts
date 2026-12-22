/**
 * The league membership repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { PrismaLeagueMembershipRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, leagueMembershipCache } from '../helpers';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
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

/** The repository, each membership writer run in a write route's unit of work, where its lock holds. */
const memberships = () => eachCallAsWriteRoute(
  new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
  ['create', 'changeRole', 'rejoinAsMember', 'inactivate'],
);

describe('PrismaLeagueMembershipRepository named changes', () => {
  async function seedMember(status: LeagueMembershipStatus) {
    const { league } = await createLeague('Named Changes');
    const user = await createTestUser();
    const row = await addMember(league.id, user.user.id, LeagueRole.MEMBER, status);
    return { league, user, row };
  }

  it('[leaves-others] changes only the role of the membership named (PrismaLeagueMembershipRepository.changeRole), leaving its status and another member alone', async () => {
    const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
    const other = await createTestUser();
    const otherRow = await addMember(league.id, other.user.id, LeagueRole.MEMBER);

    const changed = await memberships().changeRole(row, LeagueRole.COMMISSIONER);

    expect(changed).toMatchObject({ id: row.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    await expect(getAppPrisma().leagueMembership.findUniqueOrThrow({ where: { id: otherRow.id } })).resolves.toMatchObject({ role: LeagueRole.MEMBER });
  });

  it('rejoins an inactive member as a plain member from the date given', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.INACTIVE);
    const joinedAt = new Date('2026-12-01T00:00:00Z');

    const rejoined = await memberships().rejoinAsMember(row, joinedAt);

    expect(rejoined).toMatchObject({ id: row.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt });
  });

  it('answers null and leaves the row alone when asked to rejoin a membership that is already active', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.ACTIVE);

    await expect(memberships().rejoinAsMember(row, new Date('2026-12-01T00:00:00Z'))).resolves.toBeNull();

    await expect(getAppPrisma().leagueMembership.findUniqueOrThrow({ where: { id: row.id } })).resolves.toMatchObject({ joinedAt: row.joinedAt });
  });

  it('inactivates an active membership, and answers null for one already inactive', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.ACTIVE);
    const repo = memberships();

    await expect(repo.inactivate(row)).resolves.toMatchObject({ id: row.id, status: LeagueMembershipStatus.INACTIVE });
    await expect(repo.inactivate(row)).resolves.toBeNull();
  });
  it('refuses to write a membership outside a unit of work, where the league\'s lock would be released at once', async () => {
    const { row } = await seedMember(LeagueMembershipStatus.ACTIVE);

    await expect(new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).inactivate(row))
      .rejects.toThrow('outside a unit of work');
  });

  describe('each membership writer waits for the league\'s row before it writes (#3503)', () => {
    /** Holds the league's row as another membership writer would, and answers what `write` answered once let through. */
    async function behindLeagueRow(leagueId: string, write: () => Promise<unknown>) {
      const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR NO KEY UPDATE`);
      const pid = await holder.ready;
      const written = write();
      // Fails unless the write waits on the held row.
      await waitUntilBlockedBy(getPrisma(), pid);
      await holder.release();
      return written;
    }

    it('create', async () => {
      const { league } = await seedMember(LeagueMembershipStatus.ACTIVE);
      const joiner = await createTestUser();
      await expect(behindLeagueRow(league.id, () => memberships().create({ leagueId: league.id, userId: joiner.user.id, role: LeagueRole.MEMBER, joinedAt: new Date('2026-12-01T00:00:00Z') })))
        .resolves.toMatchObject({ leagueId: league.id, userId: joiner.user.id, status: LeagueMembershipStatus.ACTIVE });
    });

    it('rejoinAsMember', async () => {
      const { league, row } = await seedMember(LeagueMembershipStatus.INACTIVE);
      await expect(behindLeagueRow(league.id, () => memberships().rejoinAsMember(row, new Date('2026-12-01T00:00:00Z'))))
        .resolves.toMatchObject({ id: row.id, status: LeagueMembershipStatus.ACTIVE });
    });

    it('inactivate', async () => {
      const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
      await expect(behindLeagueRow(league.id, () => memberships().inactivate(row)))
        .resolves.toMatchObject({ id: row.id, status: LeagueMembershipStatus.INACTIVE });
    });

    it('changeRole', async () => {
      const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
      await expect(behindLeagueRow(league.id, () => memberships().changeRole(row, LeagueRole.COMMISSIONER)))
        .resolves.toMatchObject({ id: row.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    });

    it('changeRole answers null and writes no role when the writer it waited for ended the membership', async () => {
      const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
      const holder = holdTransaction(getPrisma(), async (tx) => {
        await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${league.id}::uuid FOR NO KEY UPDATE`;
        await tx.$executeRaw`UPDATE "league_memberships" SET status = 'INACTIVE' WHERE id = ${row.id}::uuid`;
      });
      const pid = await holder.ready;
      const written = memberships().changeRole(row, LeagueRole.COMMISSIONER);
      await waitUntilBlockedBy(getPrisma(), pid);
      await holder.release();

      await expect(written).resolves.toBeNull();
      await expect(getAppPrisma().leagueMembership.findUniqueOrThrow({ where: { id: row.id } })).resolves.toMatchObject({ role: LeagueRole.MEMBER });
    });

    it('inactivate decides on the status the writer it waited for left, read after the lock and not before', async () => {
      const { league, row } = await seedMember(LeagueMembershipStatus.ACTIVE);
      // The other writer ends the membership while it holds the league's row (a removal sent at the same moment).
      const holder = holdTransaction(getPrisma(), async (tx) => {
        await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${league.id}::uuid FOR NO KEY UPDATE`;
        await tx.$executeRaw`UPDATE "league_memberships" SET status = 'INACTIVE' WHERE id = ${row.id}::uuid`;
      });
      const pid = await holder.ready;
      const written = memberships().inactivate(row);
      await waitUntilBlockedBy(getPrisma(), pid);
      await holder.release();

      await expect(written).resolves.toBeNull();
    });
  });
});

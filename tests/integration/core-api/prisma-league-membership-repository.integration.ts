/**
 * The league membership repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { PrismaLeagueMembershipRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { addMember, createLeague } from '../league-fixture';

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

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma()).findByLeagues([league.id]);

    expect(rows.map((row) => row.userId).sort()).toEqual([commissioner.id, member.user.id].sort());
    expect(rows.some((row) => row.userId === other.commissioner.id)).toBe(false);
  });

  it('[named-roles] reads only the active memberships holding a named role, leaving out a plain member', async () => {
    const { league, commissioner } = await createLeague('Named Roles');
    const member = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma()).findByLeagues([league.id], [LeagueRole.COMMISSIONER]);

    expect(rows.map((row) => row.userId)).toEqual([commissioner.id]);
  });
});

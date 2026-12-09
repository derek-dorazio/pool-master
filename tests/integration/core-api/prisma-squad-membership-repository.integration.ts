/**
 * The squad membership repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeagueRole, SquadMembershipStatus } from '@poolmaster/shared/domain';
import { PrismaSquadMembershipRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { addMember, createLeague } from '../league-fixture';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaSquadMembershipRepository', () => {
  /** Two squads in one league: the first with an active and an inactive owner, the second with one owner. */
  async function seedOwners() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Owners');
    const coOwner = await createTestUser();
    const leftOwner = await createTestUser();
    const otherOwner = await createTestUser();
    for (const user of [coOwner, leftOwner, otherOwner]) await addMember(league.id, user.user.id, LeagueRole.MEMBER);
    const first = await prisma.squad.create({ data: { leagueId: league.id, name: 'First Owners', createdBy: commissioner.id } });
    const second = await prisma.squad.create({ data: { leagueId: league.id, name: 'Second Owners', createdBy: commissioner.id } });
    const third = await prisma.squad.create({ data: { leagueId: league.id, name: 'Third Owners', createdBy: commissioner.id } });
    const joined = (day: number) => new Date(`2026-04-0${String(day)}T00:00:00Z`);
    const owner = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: commissioner.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(1) } });
    const co = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: coOwner.user.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(3) } });
    const left = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: leftOwner.user.id, status: SquadMembershipStatus.INACTIVE, joinedAt: joined(2) } });
    const secondOwner = await prisma.squadMembership.create({ data: { squadId: second.id, leagueId: league.id, userId: otherOwner.user.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(4) } });
    return { first, second, third, owner, co, left, secondOwner, commissioner, otherOwner };
  }

  it('[active-only] findBySquad reads the squad\'s active memberships in join order by default, leaving out an inactive one and another squad\'s', async () => {
    const { first, owner, co } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquad(first.id);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id]);
  });

  it('[with-inactive] findBySquad reads every membership of the squad in join order when inactive ones are asked for, leaving out another squad\'s', async () => {
    const { first, owner, co, left } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquad(first.id, true);

    expect(rows.map((row) => row.id)).toEqual([owner.id, left.id, co.id]);
  });

  it('[active-only] findBySquads reads the named squads\' active memberships by default, leaving out an inactive one and a squad not named', async () => {
    const { first, second, owner, co, secondOwner } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquads([first.id, second.id]);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id, secondOwner.id]);
  });

  it('[with-inactive] findBySquads reads every membership of the named squads when inactive ones are asked for, leaving out a squad not named', async () => {
    const { first, owner, co, left } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquads([first.id], true);

    expect(rows.map((row) => row.id)).toEqual([owner.id, left.id, co.id]);
  });

  it('findBySquadAndUser reads one owner\'s membership of the squad, and null for an owner of another squad', async () => {
    const { first, co, otherOwner } = await seedOwners();
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.findBySquadAndUser(first.id, co.userId)).resolves.toMatchObject({ id: co.id, squadId: first.id });
    await expect(repo.findBySquadAndUser(first.id, otherOwner.user.id)).resolves.toBeNull();
  });
});

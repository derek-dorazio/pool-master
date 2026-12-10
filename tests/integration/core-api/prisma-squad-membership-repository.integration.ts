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

  it('findBySquad reads the squad\'s active memberships in join order, leaving out an inactive one and another squad\'s', async () => {
    const { first, owner, co } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquad(first.id);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id]);
  });

  it('findBySquads reads the named squads\' active memberships, leaving out an inactive one and a squad not named', async () => {
    const { first, second, owner, co, secondOwner } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquads([first.id, second.id]);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id, secondOwner.id]);
  });

  it('findBySquadAndUser reads one owner\'s membership of the squad, and null for an owner of another squad', async () => {
    const { first, co, otherOwner } = await seedOwners();
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.findBySquadAndUser(first.id, co.userId)).resolves.toMatchObject({ id: co.id, squadId: first.id });
    await expect(repo.findBySquadAndUser(first.id, otherOwner.user.id)).resolves.toBeNull();
  });
});

describe('PrismaSquadMembershipRepository named changes', () => {
  /** One league with two squads and an owner seat on the first, in the status given. */
  async function seedSeat(status: SquadMembershipStatus) {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Seats');
    const first = await prisma.squad.create({ data: { leagueId: league.id, name: 'First Seats', createdBy: commissioner.id } });
    const second = await prisma.squad.create({ data: { leagueId: league.id, name: 'Second Seats', createdBy: commissioner.id } });
    const seat = await prisma.squadMembership.create({
      data: { squadId: first.id, leagueId: league.id, userId: commissioner.id, status, joinedAt: new Date('2026-04-01T00:00:00Z') },
    });
    return { first, second, seat };
  }
  const JOINED = new Date('2026-12-01T00:00:00Z');

  it('reactivates an inactive seat on its own squad from the date given, and answers null for an active one', async () => {
    const { first, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.reactivate(seat.id, JOINED)).resolves.toMatchObject({ id: seat.id, squadId: first.id, status: SquadMembershipStatus.ACTIVE, joinedAt: JOINED });
    await expect(repo.reactivate(seat.id, new Date('2026-12-02T00:00:00Z'))).resolves.toBeNull();
  });

  it('reseats an inactive seat on another squad, and answers null and leaves an active seat where it is', async () => {
    const inactive = await seedSeat(SquadMembershipStatus.INACTIVE);
    const active = await seedSeat(SquadMembershipStatus.ACTIVE);
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.reseat(inactive.seat.id, inactive.second.id, JOINED)).resolves.toMatchObject({ squadId: inactive.second.id, status: SquadMembershipStatus.ACTIVE, joinedAt: JOINED });
    await expect(repo.reseat(active.seat.id, active.second.id, JOINED)).resolves.toBeNull();
    await expect(getPrisma().squadMembership.findUniqueOrThrow({ where: { id: active.seat.id } })).resolves.toMatchObject({ squadId: active.first.id });
  });

  it('inactivates an active seat, and answers null for one already inactive', async () => {
    const { seat } = await seedSeat(SquadMembershipStatus.ACTIVE);
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.inactivate(seat.id)).resolves.toMatchObject({ id: seat.id, status: SquadMembershipStatus.INACTIVE });
    await expect(repo.inactivate(seat.id)).resolves.toBeNull();
  });
});

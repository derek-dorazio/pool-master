/**
 * The squad membership repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeagueRole, SquadMembershipStatus, SquadStatus } from '@poolmaster/shared/domain';
import { PrismaSquadMembershipRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { rowLocksOver } from '../../support/lock-code';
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

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findBySquad(first.id);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id]);
  });

  it('findBySquads reads the named squads\' active memberships, leaving out an inactive one and a squad not named', async () => {
    const { first, second, owner, co, secondOwner } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findBySquads([first.id, second.id]);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id, secondOwner.id]);
  });

  it('findBySquadAndUser reads one owner\'s membership of the squad, and null for an owner of another squad', async () => {
    const { first, co, otherOwner } = await seedOwners();
    const repo = new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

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
  /** The repository with each seat writer run in a unit of work of its own, where the team's row lock holds (#3024). */
  const seats = () => eachCallAsWriteRoute(new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'reactivate', 'reseat', 'inactivate']);

  it('reactivates an inactive seat on its own squad from the date given, answering the squad\'s status, and a null seat for an active one', async () => {
    const { first, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
    const repo = seats();

    await expect(repo.reactivate(seat, JOINED)).resolves.toMatchObject({
      seat: { id: seat.id, squadId: first.id, status: SquadMembershipStatus.ACTIVE, joinedAt: JOINED },
      squadStatus: SquadStatus.ACTIVE,
    });
    await expect(repo.reactivate(seat, new Date('2026-12-02T00:00:00Z'))).resolves.toMatchObject({ seat: null });
  });

  it('reseats an inactive seat on another squad, and answers a null seat and leaves an active seat where it is', async () => {
    const inactive = await seedSeat(SquadMembershipStatus.INACTIVE);
    const active = await seedSeat(SquadMembershipStatus.ACTIVE);
    const repo = seats();

    await expect(repo.reseat(inactive.seat, inactive.second.id, JOINED)).resolves.toMatchObject({
      seat: { squadId: inactive.second.id, status: SquadMembershipStatus.ACTIVE, joinedAt: JOINED },
      squadStatus: SquadStatus.ACTIVE,
    });
    await expect(repo.reseat(active.seat, active.second.id, JOINED)).resolves.toMatchObject({ seat: null });
    await expect(getPrisma().squadMembership.findUniqueOrThrow({ where: { id: active.seat.id } })).resolves.toMatchObject({ squadId: active.first.id });
  });

  it('inactivates an active seat, and answers a null seat for one already inactive', async () => {
    const { seat } = await seedSeat(SquadMembershipStatus.ACTIVE);
    const repo = seats();

    await expect(repo.inactivate(seat)).resolves.toMatchObject({ seat: { id: seat.id, status: SquadMembershipStatus.INACTIVE }, squadStatus: SquadStatus.ACTIVE });
    await expect(repo.inactivate(seat)).resolves.toMatchObject({ seat: null });
  });

  it('writes nothing for a seat paired with another squad\'s id, on reactivate and on inactivate', async () => {
    const inactive = await seedSeat(SquadMembershipStatus.INACTIVE);
    const active = await seedSeat(SquadMembershipStatus.ACTIVE);
    const repo = seats();

    await expect(repo.reactivate({ id: inactive.seat.id, squadId: inactive.second.id }, JOINED)).resolves.toMatchObject({ seat: null });
    await expect(repo.inactivate({ id: active.seat.id, squadId: active.second.id })).resolves.toMatchObject({ seat: null });
    await expect(getPrisma().squadMembership.findUniqueOrThrow({ where: { id: inactive.seat.id } })).resolves.toMatchObject({ status: SquadMembershipStatus.INACTIVE });
    await expect(getPrisma().squadMembership.findUniqueOrThrow({ where: { id: active.seat.id } })).resolves.toMatchObject({ status: SquadMembershipStatus.ACTIVE });
  });

  it('refuses to take a team\'s row lock outside a unit of work, where it would be released at once', async () => {
    const { first, seat } = await seedSeat(SquadMembershipStatus.ACTIVE);

    await expect(new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).inactivate({ id: seat.id, squadId: first.id }))
      .rejects.toThrow('outside a unit of work');
  });

  describe('each seat writer waits for the team\'s row before it writes, and answers the team\'s status', () => {
    /** Holds the team's row as another writer would, and answers what `write` answered once it was let through. */
    async function behindTeamRow(squadId: string, write: () => Promise<unknown>) {
      const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR UPDATE`);
      const pid = await holder.ready;
      const written = write();
      // Fails unless the write waits on the held row.
      await waitUntilBlockedBy(getPrisma(), pid);
      await holder.release();
      return written;
    }

    it('answers the status the team was left in by the writer it waited for, read after the lock and not before', async () => {
      const { second, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
      const newcomer = await createTestUser();
      // The other writer moves the team to INACTIVE while it holds the row (a commissioner's
      // inactivate). A status read before the lock would answer ACTIVE.
      const holder = holdTransaction(getPrisma(), async (tx) => {
        await tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${second.id}::uuid FOR UPDATE`;
        await tx.$executeRaw`UPDATE "squads" SET status = 'INACTIVE' WHERE id = ${second.id}::uuid`;
      });
      const pid = await holder.ready;
      const written = seats().create({ squadId: second.id, leagueId: seat.leagueId, userId: newcomer.user.id, joinedAt: JOINED });
      await waitUntilBlockedBy(getPrisma(), pid);
      await holder.release();

      await expect(written).resolves.toMatchObject({ seat: { squadId: second.id }, squadStatus: SquadStatus.INACTIVE });
    });

    it('create', async () => {
      const { second, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
      const newcomer = await createTestUser();
      await expect(behindTeamRow(second.id, () => seats().create({ squadId: second.id, leagueId: seat.leagueId, userId: newcomer.user.id, joinedAt: JOINED })))
        .resolves.toMatchObject({ seat: { squadId: second.id }, squadStatus: SquadStatus.ACTIVE });
    });

    it('reactivate', async () => {
      const { first, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
      await expect(behindTeamRow(first.id, () => seats().reactivate(seat, JOINED)))
        .resolves.toMatchObject({ seat: { id: seat.id }, squadStatus: SquadStatus.ACTIVE });
    });

    it('reseat', async () => {
      const { second, seat } = await seedSeat(SquadMembershipStatus.INACTIVE);
      await expect(behindTeamRow(second.id, () => seats().reseat(seat, second.id, JOINED)))
        .resolves.toMatchObject({ seat: { squadId: second.id }, squadStatus: SquadStatus.ACTIVE });
    });

    it('inactivate', async () => {
      const { first, seat } = await seedSeat(SquadMembershipStatus.ACTIVE);
      await expect(behindTeamRow(first.id, () => seats().inactivate(seat)))
        .resolves.toMatchObject({ seat: { id: seat.id }, squadStatus: SquadStatus.ACTIVE });
    });
  });
});

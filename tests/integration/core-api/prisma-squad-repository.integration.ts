/**
 * The squad repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { PrismaSquadRepository } from '../../../packages/core-api/src/adapters';
import { namingSquad } from '../../../packages/core-api/src/modules/squads/squad-name';
import { SquadMembershipStatus, SquadStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { asWriteRoute, cleanupTestData, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaSquadRepository.findActiveOfLeague and findAllOfLeague', () => {
  async function seedSquads() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad List');
    const other = await createLeague('Other Squad List');
    const active = await prisma.squad.create({ data: { leagueId: league.id, name: 'Active Team', createdBy: commissioner.id } });
    const retired = await prisma.squad.create({ data: { leagueId: league.id, name: 'Retired Team', createdBy: commissioner.id } });
    // Ended through its owner, as an ownerless team is (#3024).
    await asWriteRoute(() => squadRepo().inactivateIfOwnerless(retired.id));
    await prisma.squad.create({ data: { leagueId: other.league.id, name: 'Other Team', createdBy: other.commissioner.id } });
    return { league, active, retired };
  }

  it('findActiveOfLeague reads the league\'s active squads, leaving out an inactive one and another league\'s', async () => {
    const { league, active } = await seedSquads();

    const squads = await eachCallAsWriteRoute(new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'editDetails']).findActiveOfLeague(league.id);

    expect(squads.map((squad) => squad.id)).toEqual([active.id]);
  });

  it('findAllOfLeague reads every squad of the league, oldest first, an inactive one too, leaving out another league\'s', async () => {
    const { league, active, retired } = await seedSquads();

    const squads = await eachCallAsWriteRoute(new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'editDetails']).findAllOfLeague(league.id);

    expect(squads.map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });
});

/** The repository with each status writer run in a unit of work of its own, where the team's row lock holds (#3024). */
const squadRepo = () => eachCallAsWriteRoute(new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['activate', 'inactivateIfOwnerless', 'deleteSquadCascade']);

/** A league with two teams, and an owner seat on the first in the status given, when given. */
async function seedTeams(seat?: SquadMembershipStatus) {
  const prisma = getPrisma();
  const { league, commissioner } = await createLeague('Squad Switch');
  const squad = await prisma.squad.create({ data: { leagueId: league.id, name: 'Switched Team', createdBy: commissioner.id } });
  const other = await prisma.squad.create({ data: { leagueId: league.id, name: 'Untouched Team', createdBy: commissioner.id } });
  if (seat) await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: league.id, userId: commissioner.id, status: seat } });
  return { squad, other };
}

const statusOf = async (squadId: string) => (await getPrisma().squad.findUniqueOrThrow({ where: { id: squadId } })).status;

describe('PrismaSquadRepository named changes', () => {
  it('creates a squad ACTIVE', async () => {
    const { league, commissioner } = await createLeague('Squad Create');
    const created = await eachCallAsWriteRoute(new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'editDetails']).create({ leagueId: league.id, createdBy: commissioner.id, name: 'Created Team', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD });
    expect(created.status).toBe(SquadStatus.ACTIVE);
  });

  it('[leaves-others] inactivateIfOwnerless moves an ownerless active squad to INACTIVE (PrismaSquadRepository.moveStatus), leaving another squad alone', async () => {
    const { squad, other } = await seedTeams(SquadMembershipStatus.INACTIVE);

    await expect(squadRepo().inactivateIfOwnerless(squad.id)).resolves.toBe(true);
    await expect(statusOf(squad.id)).resolves.toBe(SquadStatus.INACTIVE);
    await expect(statusOf(other.id)).resolves.toBe(SquadStatus.ACTIVE);
  });

  it('inactivateIfOwnerless keeps a squad with an active seat, and answers false for one already inactive', async () => {
    const owned = await seedTeams(SquadMembershipStatus.ACTIVE);
    await expect(squadRepo().inactivateIfOwnerless(owned.squad.id)).resolves.toBe(false);
    await expect(statusOf(owned.squad.id)).resolves.toBe(SquadStatus.ACTIVE);

    const ownerless = await seedTeams();
    await squadRepo().inactivateIfOwnerless(ownerless.squad.id);
    await expect(squadRepo().inactivateIfOwnerless(ownerless.squad.id)).resolves.toBe(false);
  });

  it('[leaves-others] activate moves an inactive squad to ACTIVE, answers false for an active one, and leaves another squad alone', async () => {
    const { squad, other } = await seedTeams();
    await squadRepo().inactivateIfOwnerless(squad.id);
    await squadRepo().inactivateIfOwnerless(other.id);

    await expect(squadRepo().activate(squad.id)).resolves.toBe(true);
    await expect(squadRepo().activate(squad.id)).resolves.toBe(false);
    await expect(statusOf(squad.id)).resolves.toBe(SquadStatus.ACTIVE);
    await expect(statusOf(other.id)).resolves.toBe(SquadStatus.INACTIVE);
  });

  it('deleteSquadCascade answers false for an active squad and deletes nothing', async () => {
    const { squad } = await seedTeams(SquadMembershipStatus.ACTIVE);

    await expect(squadRepo().deleteSquadCascade(squad.id)).resolves.toBe(false);
    await expect(getPrisma().squad.count({ where: { id: squad.id } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { squadId: squad.id } })).resolves.toBe(1);
  });

  it('[leaves-others] deleteSquadCascade deletes an inactive squad with its seats, leaving another squad alone', async () => {
    const { squad, other } = await seedTeams(SquadMembershipStatus.INACTIVE);
    await squadRepo().inactivateIfOwnerless(squad.id);

    await expect(squadRepo().deleteSquadCascade(squad.id)).resolves.toBe(true);
    await expect(getPrisma().squad.count({ where: { id: { in: [squad.id, other.id] } } })).resolves.toBe(1);
  });

  it('refuses a rename to a name another team of the league holds as that name taken, SQUAD_NAME_TAKEN, not a server error, leaving the team its name', async () => {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad Rename Race');
    const squad = await prisma.squad.create({ data: { leagueId: league.id, name: 'Renamed Team', createdBy: commissioner.id } });
    await prisma.squad.create({ data: { leagueId: league.id, name: 'Holder Team', createdBy: commissioner.id } });
    const repo = eachCallAsWriteRoute(new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'editDetails']);

    await expect(namingSquad('Holder Team', () => repo.editDetails(squad.id, { name: 'Holder Team' }))).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN' });
    await expect(prisma.squad.findUniqueOrThrow({ where: { id: squad.id } })).resolves.toMatchObject({ name: 'Renamed Team' });
  });
});

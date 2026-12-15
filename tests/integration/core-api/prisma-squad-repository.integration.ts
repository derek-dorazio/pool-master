/**
 * The squad repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { PrismaSquadRepository } from '../../../packages/core-api/src/adapters';
import { namingSquad } from '../../../packages/core-api/src/modules/squads/squad-name';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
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

describe('PrismaSquadRepository.findByLeague', () => {
  async function seedSquads() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad List');
    const other = await createLeague('Other Squad List');
    const active = await prisma.squad.create({ data: { leagueId: league.id, name: 'Active Team', createdBy: commissioner.id } });
    const retired = await prisma.squad.create({ data: { leagueId: league.id, name: 'Retired Team', createdBy: commissioner.id, isActive: false } });
    await prisma.squad.create({ data: { leagueId: other.league.id, name: 'Other Team', createdBy: other.commissioner.id } });
    return { league, active, retired };
  }

  it('[active-only] reads the league\'s active squads by default, leaving out an inactive one and another league\'s', async () => {
    const { league, active } = await seedSquads();

    const squads = await new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findByLeague(league.id);

    expect(squads.map((squad) => squad.id)).toEqual([active.id]);
  });

  it('[with-inactive] reads every squad of the league, oldest first, when inactive ones are asked for, still leaving out another league\'s', async () => {
    const { league, active, retired } = await seedSquads();

    const squads = await new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findByLeague(league.id, true);

    expect(squads.map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });
});

describe('PrismaSquadRepository named changes', () => {
  it('inactivates and activates the squad named, leaving another squad alone', async () => {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad Switch');
    const squad = await prisma.squad.create({ data: { leagueId: league.id, name: 'Switched Team', createdBy: commissioner.id } });
    const other = await prisma.squad.create({ data: { leagueId: league.id, name: 'Untouched Team', createdBy: commissioner.id } });
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(repo.inactivate(squad.id)).resolves.toMatchObject({ id: squad.id, isActive: false });
    await expect(repo.activate(squad.id)).resolves.toMatchObject({ id: squad.id, isActive: true });
    await expect(prisma.squad.findUniqueOrThrow({ where: { id: other.id } })).resolves.toMatchObject({ isActive: true });
  });

  it('refuses a rename to a name another team of the league holds as that name taken, SQUAD_NAME_TAKEN, not a server error, leaving the team its name', async () => {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad Rename Race');
    const squad = await prisma.squad.create({ data: { leagueId: league.id, name: 'Renamed Team', createdBy: commissioner.id } });
    await prisma.squad.create({ data: { leagueId: league.id, name: 'Holder Team', createdBy: commissioner.id } });
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(namingSquad('Holder Team', () => repo.editDetails(squad.id, { name: 'Holder Team' }))).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN' });
    await expect(prisma.squad.findUniqueOrThrow({ where: { id: squad.id } })).resolves.toMatchObject({ name: 'Renamed Team' });
  });
});

/**
 * The squad repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { SquadNameTakenError } from '../../../packages/core-api/src/modules/squads/errors';
import { namingSquad } from '../../../packages/core-api/src/modules/squads/squad-name';
import { SquadMembershipStatus, SquadStatus, TeamIconKey } from '@poolmaster/shared/domain';
import { createTestUser, asWriteRoute, cleanupTestData, eachCallAsWriteRoute, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaSquadRepository.findAllOfLeague', () => {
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

  it('findAllOfLeague reads every squad of the league, oldest first, an inactive one too, leaving out another league\'s', async () => {
    const { league, active, retired } = await seedSquads();

    const squads = await eachCallAsWriteRoute(integrationAdapters().squads, ['create', 'editDetails']).findAllOfLeague(league.id);

    expect(squads.map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });
});

/** The repository with each status writer run in a unit of work of its own, where the team's row lock holds (#3024). */
const squadRepo = () => eachCallAsWriteRoute(integrationAdapters().squads, ['activate', 'inactivateIfOwnerless', 'holdForDelete', 'deleteHeld']);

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
    const created = await eachCallAsWriteRoute(integrationAdapters().squads, ['create', 'editDetails']).create({ leagueId: league.id, createdBy: commissioner.id, name: 'Created Team', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD });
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

  it('holdForDelete answers false for an active squad, and deleteHeld throws for one, deleting nothing', async () => {
    const { squad } = await seedTeams(SquadMembershipStatus.ACTIVE);

    await expect(squadRepo().holdForDelete(squad.id)).resolves.toBe(false);
    await expect(squadRepo().deleteHeld(squad.id)).rejects.toThrow();
    await expect(getPrisma().squad.count({ where: { id: squad.id } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { squadId: squad.id } })).resolves.toBe(1);
  });

  it('[leaves-others] deleteHeld deletes an inactive squad it holds with its owner invitations and its seats, leaving another squad and its seat and invitation alone', async () => {
    const prisma = getPrisma();
    const { squad, other } = await seedTeams(SquadMembershipStatus.INACTIVE);
    const { user: otherOwner } = await createTestUser();
    await prisma.squadMembership.create({ data: { squadId: other.id, leagueId: other.leagueId, userId: otherOwner.id, status: SquadMembershipStatus.INACTIVE } });
    for (const { id: squadId, leagueId, createdBy } of [squad, other]) {
      await prisma.squadOwnerInvitation.create({ data: { leagueId, squadId, email: `owner-${squadId.slice(0, 8)}@integration.test`, inviteCode: `SQD${squadId.slice(0, 8)}`, invitedBy: createdBy, expiresAt: new Date(Date.now() + 86_400_000) } });
    }
    await squadRepo().inactivateIfOwnerless(squad.id);

    await expect(squadRepo().holdForDelete(squad.id)).resolves.toBe(true);
    await squadRepo().deleteHeld(squad.id);

    const left = async (squadId: string) => [
      await prisma.squad.count({ where: { id: squadId } }),
      await prisma.squadMembership.count({ where: { squadId } }),
      await prisma.squadOwnerInvitation.count({ where: { squadId } }),
    ];
    expect(await left(squad.id)).toEqual([0, 0, 0]);
    expect(await left(other.id)).toEqual([1, 1, 1]);
  });

  it('refuses a rename to a name another team of the league holds as that name taken, SQUAD_NAME_TAKEN, not a server error, leaving the team its name', async () => {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad Rename Race');
    const squad = await prisma.squad.create({ data: { leagueId: league.id, name: 'Renamed Team', createdBy: commissioner.id } });
    await prisma.squad.create({ data: { leagueId: league.id, name: 'Holder Team', createdBy: commissioner.id } });
    const repo = eachCallAsWriteRoute(integrationAdapters().squads, ['create', 'editDetails']);

    await expect(namingSquad('Holder Team', (name) => new SquadNameTakenError(name), () => repo.editDetails(squad.id, { name: 'Holder Team' }))).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN' });
    await expect(prisma.squad.findUniqueOrThrow({ where: { id: squad.id } })).resolves.toMatchObject({ name: 'Renamed Team' });
  });
});

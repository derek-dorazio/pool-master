/**
 * `LeagueService.deleteInactiveLeague` deletes the league and everything in it by its league id,
 * through `LeagueDelete.deleteInactive` (#3004), each owner its own rows (#3997): picks, entries, contest configurations,
 * contests, invitations, team seats, memberships and teams. Every one of those writes picks its
 * rows by the league, so another league's rows must come through untouched, and the writes land
 * together in the write route's unit of work or not at all. No mocks.
 */
import { buildLeagueDelete } from '../../../packages/core-api/src/composition/services';
import { randomUUID } from 'node:crypto';
import { LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { expectDefined } from '../../support/expect-defined';
import { ensureSeasonCupDefinition, asWriteRoute, asWriteRouteCalls, cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, leagueMembershipCache, integrationAdapters, integrationOwners } from '../helpers';
import { CLOSED_YEAR_ROW } from '../../support/points-profiles';
import { withFixtureConfiguration } from '../../support/contest-rows';
import { ContestType } from '@poolmaster/shared/domain';
import { fixtureSeasonId, fixtureTourId } from '../../support/event-edition';
import { whileTableRefuses } from '../refused-writes';
import { seedContest, seedEvent, seedLeague } from '../contracts/postgres-rows';
import { leftoverConfigurationRowIds } from '../../support/leftover-configuration-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function leagueService(): LeagueService {
  return new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache,
    leagues: integrationAdapters().leagues,
    memberships: integrationAdapters().leagueMemberships,
    squads: integrationAdapters().squads, squadMemberships: integrationAdapters().squadMemberships,
    users: integrationAdapters().users,
    pointsProfiles: integrationOwners().profiles.pointsProfiles,
    championshipProfiles: integrationOwners().profiles.championshipProfiles,
    leagueDelete: buildLeagueDelete(integrationAdapters()),
  });
}

/** An inactive league with a team, its owner's seat, an invitation, an owner invitation, and a contest holding the team's entry. */
async function fullLeague(eventId: string): Promise<{ leagueId: string; leagueCode: string }> {
  const prisma = getPrisma();
  const { leagueId, commissionerId } = await seedLeague('Delete');
  const squad = await prisma.squad.create({ data: { leagueId, createdBy: commissionerId, name: `Team ${randomUUID().slice(0, 8)}` } });
  await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId, userId: commissionerId, status: 'ACTIVE', joinedAt: new Date() } });
  await prisma.leagueInvitation.create({ data: { leagueId, inviteCode: `DEL${randomUUID().slice(0, 8)}`, invitedBy: commissionerId } });
  await prisma.squadOwnerInvitation.create({
    data: { leagueId, squadId: squad.id, email: `owner-${randomUUID().slice(0, 8)}@integration.test`, inviteCode: `DELO${randomUUID().slice(0, 8)}`, invitedBy: commissionerId, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const contestId = await seedContest(leagueId, [eventId]);
  await withFixtureConfiguration(prisma, { id: contestId, contestType: ContestType.TIERED });
  await prisma.contestEntry.create({ data: { contestId, squadId: squad.id, entryNumber: 1, name: 'Entry' } });
  const { leagueCode } = expectDefined(await asWriteRoute(() => integrationAdapters().leagues.inactivate(leagueId)));
  return { leagueId, leagueCode };
}

/** How many of each row the league holds. */
async function rowsOf(leagueId: string): Promise<Record<string, number>> {
  const prisma = getPrisma();
  const [leagues, contests, entries, invitations, ownerInvitations, seats, memberships, squads] = await Promise.all([
    prisma.league.count({ where: { id: leagueId } }),
    prisma.contest.count({ where: { leagueId } }),
    prisma.contestEntry.count({ where: { contest: { leagueId } } }),
    prisma.leagueInvitation.count({ where: { leagueId } }),
    prisma.squadOwnerInvitation.count({ where: { leagueId } }),
    prisma.squadMembership.count({ where: { leagueId } }),
    prisma.leagueMembership.count({ where: { leagueId } }),
    prisma.squad.count({ where: { leagueId } }),
  ]);
  return { leagues, contests, entries, invitations, ownerInvitations, seats, memberships, squads };
}

describe('LeagueService.deleteInactiveLeague', () => {
  it('[leaves-others] deletes the inactive league with its contests, entries, invitations, seats, memberships and teams, leaving another league\'s every row', async () => {
    const eventId = await seedEvent();
    const doomed = await fullLeague(eventId);
    const other = await fullLeague(eventId);
    const before = await rowsOf(other.leagueId);

    await runWithReadMemo(() => asWriteRoute(() => leagueService().deleteInactiveLeague(doomed.leagueId, doomed.leagueCode)));

    expect(await rowsOf(doomed.leagueId)).toEqual({ leagues: 0, contests: 0, entries: 0, invitations: 0, ownerInvitations: 0, seats: 0, memberships: 0, squads: 0 });
    expect(before).toEqual({ leagues: 1, contests: 1, entries: 1, invitations: 1, ownerInvitations: 1, seats: 1, memberships: 1, squads: 1 });
    expect(await rowsOf(other.leagueId)).toEqual(before);
  });
});

describe('LeagueDelete', () => {
  describe('deleteInactive', () => {
    it('[leaves-others] deletes the league with every row it holds, leaving another league\'s every row', async () => {
      const eventId = await seedEvent();
      const doomed = await fullLeague(eventId);
      const other = await fullLeague(eventId);
      const before = await rowsOf(other.leagueId);

      await asWriteRoute(() => buildLeagueDelete(integrationAdapters()).deleteInactive(doomed.leagueId));

      expect(await rowsOf(doomed.leagueId)).toEqual({ leagues: 0, contests: 0, entries: 0, invitations: 0, ownerInvitations: 0, seats: 0, memberships: 0, squads: 0 });
      expect(await rowsOf(other.leagueId)).toEqual(before);
    });

    it('answers false and deletes nothing for a league that is active again by the time its row is locked (#3024)', async () => {
      const eventId = await seedEvent();
      const league = await fullLeague(eventId);
      await asWriteRoute(() => integrationAdapters().leagues.activate(league.leagueId));
      const before = await rowsOf(league.leagueId);

      await expect(asWriteRoute(() => buildLeagueDelete(integrationAdapters()).deleteInactive(league.leagueId))).resolves.toBe(false);

      expect(await rowsOf(league.leagueId)).toEqual(before);
    });
  });
});

// Each owner's part of the delete on its own (#3997), as `LeagueDelete` calls it: the rows of the
// one league, and no row another owner deletes.
describe('PrismaContestDeletes', () => {
  it('[leaves-others] PrismaContestDeletes.deleteAllOfLeague deletes the league\'s contests with their entries, keeping its teams and another league\'s contest', async () => {
    const eventId = await seedEvent();
    const [doomed, other] = [await fullLeague(eventId), await fullLeague(eventId)];
    const before = await rowsOf(doomed.leagueId);
    const leftoverBefore = await leftoverConfigurationRowIds(getPrisma());

    await asWriteRoute(() => integrationAdapters().contestDeletes.deleteAllOfLeague(doomed.leagueId));

    expect(await rowsOf(doomed.leagueId)).toEqual({ ...before, contests: 0, entries: 0 });
    // Its contests' rules and scoring rows went with them: none is left that nothing points at (#4044).
    expect(await leftoverConfigurationRowIds(getPrisma())).toEqual(leftoverBefore);
    expect(await rowsOf(other.leagueId)).toEqual(before);
  });
});

describe('PrismaSquadRepository', () => {
  it('[leaves-others] PrismaSquadRepository.deleteAllOfLeague deletes the league\'s teams with their seats and owner invitations, keeping its members and another league\'s team', async () => {
    const eventId = await seedEvent();
    const [doomed, other] = [await fullLeague(eventId), await fullLeague(eventId)];
    const before = await rowsOf(other.leagueId);
    await asWriteRoute(() => integrationAdapters().contestDeletes.deleteAllOfLeague(doomed.leagueId));

    await asWriteRoute(() => integrationAdapters().squads.deleteAllOfLeague(doomed.leagueId));

    expect(await rowsOf(doomed.leagueId)).toEqual({ ...before, contests: 0, entries: 0, squads: 0, seats: 0, ownerInvitations: 0 });
    expect(await rowsOf(other.leagueId)).toEqual(before);
  });
});

describe('the saved history of a league under delete', () => {
  /** A league with one closed year and one cup, and how many it holds of each. */
  async function leagueWithHistory() {
    const prisma = getPrisma();
    const { leagueId } = await seedLeague('History');
    const sportLeagueId = await fixtureTourId(prisma);
    await prisma.leagueChampionshipYear.create({ data: { leagueId, championshipYear: 2025, closedAt: new Date(), ...CLOSED_YEAR_ROW } });
    await prisma.cup.create({ data: { leagueId, sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2026), cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) } });
    return { leagueId, held: async () => ({ years: await prisma.leagueChampionshipYear.count({ where: { leagueId } }), cups: await prisma.cup.count({ where: { leagueId } }) }) };
  }

  it('[leaves-others] PrismaLeagueChampionshipYearRepository.deleteAllOfLeague deletes the league\'s closed years alone, keeping its cup and another league\'s closed year', async () => {
    const [doomed, other] = [await leagueWithHistory(), await leagueWithHistory()];

    await asWriteRoute(() => integrationAdapters().leagueChampionshipYears.deleteAllOfLeague(doomed.leagueId));

    expect([await doomed.held(), await other.held()]).toEqual([{ years: 0, cups: 1 }, { years: 1, cups: 1 }]);
  });

  it('[leaves-others] PrismaCupRepository.deleteAllOfLeague deletes the league\'s cups alone, keeping its closed year and another league\'s cup', async () => {
    const [doomed, other] = [await leagueWithHistory(), await leagueWithHistory()];

    await asWriteRoute(() => integrationAdapters().cups.deleteAllOfLeague(doomed.leagueId));

    expect([await doomed.held(), await other.held()]).toEqual([{ years: 1, cups: 0 }, { years: 1, cups: 1 }]);
  });
});

describe('PrismaLeagueRepository.deleteHeld', () => {
  it('[leaves-others] PrismaLeagueRepository.deleteHeld deletes the league with its invitations and memberships, leaving another league\'s every row', async () => {
    const eventId = await seedEvent();
    const [doomed, other] = [await fullLeague(eventId), await fullLeague(eventId)];
    const before = await rowsOf(other.leagueId);
    await asWriteRoute(async () => {
      await integrationAdapters().contestDeletes.deleteAllOfLeague(doomed.leagueId);
      await integrationAdapters().squads.deleteAllOfLeague(doomed.leagueId);
      await integrationAdapters().leagues.deleteHeld(doomed.leagueId);
    });

    expect(Object.values(await rowsOf(doomed.leagueId))).toEqual(Array(8).fill(0));
    expect(await rowsOf(other.leagueId)).toEqual(before);
  });

  it('throws for a league that is active, keeping its invitations and memberships', async () => {
    const { leagueId } = await seedLeague('Still Active');
    const before = await rowsOf(leagueId);

    await expect(asWriteRoute(() => integrationAdapters().leagues.deleteHeld(leagueId))).rejects.toThrow();

    expect(await rowsOf(leagueId)).toEqual(before);
  });
});

describe('Deleting a league lands whole or not at all', () => {
  it('keeps every contest, entry and member of the league when the league row\'s own delete is refused last', async () => {
    const eventId = await seedEvent();
    const doomed = await fullLeague(eventId);
    const before = await rowsOf(doomed.leagueId);

    await expect(whileTableRefuses(getPrisma(), 'leagues', 'DELETE', () =>
      asWriteRouteCalls(leagueService()).deleteInactiveLeague(doomed.leagueId, doomed.leagueCode))).rejects.toThrow('test refuses DELETE on leagues');

    expect(await rowsOf(doomed.leagueId)).toEqual(before);
  });
});

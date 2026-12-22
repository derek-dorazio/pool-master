/**
 * `LeagueService.deleteInactiveLeague` deletes the league and everything in it by its league id,
 * through `LeagueRepository.deleteLeagueCascade` (#3004): picks, entries, contest configurations,
 * contests, invitations, team seats, memberships and teams. Every one of those writes picks its
 * rows by the league, so another league's rows must come through untouched, and the writes land
 * together in the write route's unit of work or not at all. No mocks.
 */
import { randomUUID } from 'node:crypto';
import {
  PrismaChampionshipProfileRepository,
  PrismaLeagueCupSettingsTransaction,
  PrismaLeagueJoinTransaction,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaPointsProfileRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { expectDefined } from '../../support/expect-defined';
import { asWriteRoute, asWriteRouteCalls, cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, leagueMembershipCache, integrationAdapters } from '../helpers';
import { whileTableRefuses } from '../refused-writes';
import { seedContest, seedEvent, seedLeague } from '../contracts/postgres-rows';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function leagueService(): LeagueService {
  return new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache,
    leagues: new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    memberships: new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
    joins: new PrismaLeagueJoinTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
    users: new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    pointsProfiles: new PrismaPointsProfileRepository(getAppPrisma()),
    championshipProfiles: new PrismaChampionshipProfileRepository(getAppPrisma()),
    cupSettings: new PrismaLeagueCupSettingsTransaction(getAppPrisma()),
    contests: integrationAdapters().contests,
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

describe('LeagueRepository', () => {
  describe('deleteLeagueCascade', () => {
    it('[leaves-others] deletes the league with every row it holds, leaving another league\'s every row', async () => {
      const eventId = await seedEvent();
      const doomed = await fullLeague(eventId);
      const other = await fullLeague(eventId);
      const before = await rowsOf(other.leagueId);

      await asWriteRoute(() => integrationAdapters().leagues.deleteLeagueCascade(doomed.leagueId));

      expect(await rowsOf(doomed.leagueId)).toEqual({ leagues: 0, contests: 0, entries: 0, invitations: 0, ownerInvitations: 0, seats: 0, memberships: 0, squads: 0 });
      expect(await rowsOf(other.leagueId)).toEqual(before);
    });

    it('answers false and deletes nothing for a league that is active again by the time its row is locked (#3024)', async () => {
      const eventId = await seedEvent();
      const league = await fullLeague(eventId);
      await asWriteRoute(() => integrationAdapters().leagues.activate(league.leagueId));
      const before = await rowsOf(league.leagueId);

      await expect(asWriteRoute(() => integrationAdapters().leagues.deleteLeagueCascade(league.leagueId))).resolves.toBe(false);

      expect(await rowsOf(league.leagueId)).toEqual(before);
    });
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

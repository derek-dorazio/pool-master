/**
 * Permanently deleting an inactive team, against Postgres.
 *
 * `SquadService.deleteInactiveSquad` deletes in one transaction, in foreign-key order: the
 * team's contest picks, then its entries (standings cascade), its pending co-owner
 * invitations, its ownership rows, and the team. Only a real database can say whether that
 * order satisfies every foreign key, so this suite drives the route end to end and reads
 * what is left.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { ParticipantType } from '@poolmaster/shared/domain';
import {
  PrismaLeagueMembershipRepository,
  PrismaSquadMembershipRepository,
  PrismaSquadOwnerInvitationRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { SquadService } from '../../../packages/core-api/src/modules/squads/service';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders, leagueMembershipCache,
  integrationAdapters,
  asWriteRoute,
  asWriteRouteCalls,
} from '../helpers';
import { whileTableRefuses } from '../refused-writes';
import { holdContestLocks, holdTransaction, waitUntilBlockedBy, waitUntilBlockedThrough } from '../contest-lock';
import { freshEventEdition } from '../../support/event-edition';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { createSlottedEvent } from '../../support/slotted-events';
import { rowLocksOver } from '../../support/lock-code';
import { writeSettledStandings } from '../../support/settled-standings';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/**
 * A league with a commissioner on one team and an owner on another, and a contest where the
 * owner's team has an entry with a pick and a settled standing, plus a pending co-owner
 * invitation to the owner's team.
 */
/** Inactivates the owner's team as its commissioner does, through the route, ending its owner's seat with it (#3024). */
async function inactivateOwnerTeam(seeded: Awaited<ReturnType<typeof seedLeagueWithContestHistory>>): Promise<void> {
  const response = await getApp().inject({
    method: 'POST',
    url: `/api/v1/leagues/${seeded.league.id}/squads/${seeded.ownerSquad.id}/inactivate`,
    headers: withoutJsonBodyHeaders(seeded.commissioner.headers),
  });
  expect(response.statusCode).toBe(200);
}

async function seedLeagueWithContestHistory() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Casey', lastName: `Commish${suffix}` });
  const owner = await createTestUser({ firstName: 'Olive', lastName: `Owner${suffix}` });

  const league = await prisma.league.create({
    data: {
      cupName: 'Test Cup', leagueCode: `DEL${suffix.toUpperCase()}`,
      name: `Delete Team League ${suffix}`,
      iconKey: 'TROPHY',
    },
  });
  const seedMember = async (userId: string, role: 'COMMISSIONER' | 'MEMBER', teamName: string) => {
    await prisma.leagueMembership.create({
      data: { leagueId: league.id, userId, role, status: 'ACTIVE', joinedAt: new Date() },
    });
    const squad = await prisma.squad.create({
      data: { leagueId: league.id, name: teamName, createdBy: userId },
    });
    await prisma.squadMembership.create({
      data: { squadId: squad.id, leagueId: league.id, userId, status: 'ACTIVE', joinedAt: new Date() },
    });
    return squad;
  };
  const commissionerSquad = await seedMember(commissioner.user.id, 'COMMISSIONER', `Commish Team ${suffix}`);
  const ownerSquad = await seedMember(owner.user.id, 'MEMBER', `Owner Team ${suffix}`);

  const sport = await prisma.sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });
  const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Delete Team Event ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2030-01-01T12:00:00.000Z') }] });
  const participant = await prisma.sportLeagueParticipant.create({
    data: {
      sportLeagueId: await participantLeagueId(prisma, sport.id),
      name: `Golfer ${suffix}`,
      participantType: ParticipantType.INDIVIDUAL,
    },
  });
  const eventParticipant = await prisma.sportEventParticipant.create({
    data: { sportEventId: sportEvent.id, participantId: participant.id },
  });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEvent.id])),
      name: `Delete Team Contest ${suffix}`,
      status: 'OPEN',
      contestType: 'TIERED',
    },
  });
  const seedEntry = async (squadId: string) => {
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId, entryNumber: 1, name: `Entry ${squadId.slice(0, 6)}`, slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
    });
    await prisma.contestEntryPick.create({
      data: {
        entryId: entry.id,
        sportEventParticipantId: eventParticipant.id,
        isAutoPicked: false,
      },
    });
    // A settled standing the squad's delete must remove; how it was settled is not the subject.
    await writeSettledStandings(prisma, contest.id, [{ contestEntryId: entry.id, position: 1, displayPosition: null, scoredPickCount: 1 }]);
    return entry;
  };
  const ownerEntry = await seedEntry(ownerSquad.id);
  const commissionerEntry = await seedEntry(commissionerSquad.id);

  await prisma.squadOwnerInvitation.create({
    data: {
      leagueId: league.id,
      squadId: ownerSquad.id,
      email: `pending-${suffix}@integration.test`,
      inviteCode: `del${suffix}`,
      status: 'PENDING',
      invitedBy: owner.user.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });

  return { league, commissioner, owner, ownerSquad, commissionerSquad, ownerEntry, commissionerEntry };
}

describe('Permanently deleting an inactive team', () => {
  it('removes the team with its entries, picks, standings, owner invitations and ownership rows, and leaves every other team\'s history intact', async () => {
    const prisma = getPrisma();
    const app = getApp();
    const seeded = await seedLeagueWithContestHistory();
    const admin = await createTestUser({ isRootAdmin: true });

    const inactivate = await app.inject({
      method: 'POST',
      url: API_ROUTES.squads.inactivate(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(seeded.commissioner.headers),
    });
    expect(inactivate.statusCode).toBe(200);

    const response = await app.inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(admin.headers),
    });

    expect(response.statusCode).toBe(200);
    await expect(prisma.squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.toBeNull();
    await expect(prisma.contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
    await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.ownerEntry.id } })).resolves.toBe(0);
    await expect(prisma.contestEntryStanding.count({ where: { contestEntryId: seeded.ownerEntry.id } })).resolves.toBe(0);
    await expect(prisma.squadOwnerInvitation.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
    await expect(prisma.squadMembership.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);

    await expect(prisma.squad.findUnique({ where: { id: seeded.commissionerSquad.id } })).resolves.not.toBeNull();
    await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.commissionerEntry.id } })).resolves.toBe(1);
    await expect(prisma.contestEntryStanding.count({ where: { contestEntryId: seeded.commissionerEntry.id } })).resolves.toBe(1);
  });

  it('refuses a commissioner who is not a root admin with 403, leaving the inactive team in place', async () => {
    const prisma = getPrisma();
    const app = getApp();
    const seeded = await seedLeagueWithContestHistory();
    await inactivateOwnerTeam(seeded);

    const response = await app.inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(seeded.commissioner.headers),
    });

    expect(response.statusCode).toBe(403);
    await expect(prisma.squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.not.toBeNull();
  });

  it('refuses to delete an active team with 400, so a live team is never wiped', async () => {
    const prisma = getPrisma();
    const app = getApp();
    const seeded = await seedLeagueWithContestHistory();
    const admin = await createTestUser({ isRootAdmin: true });

    const response = await app.inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(admin.headers),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'SQUAD_DELETE_REQUIRES_INACTIVE' } });
    await expect(prisma.contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(1);
  });

  it('refuses to delete an inactive team with a place in a finished contest with 400 SQUAD_DELETE_HAS_RESULTS, so no cup or past year loses a finisher', async () => {
    const prisma = getPrisma();
    const app = getApp();
    const seeded = await seedLeagueWithContestHistory();
    const admin = await createTestUser({ isRootAdmin: true });
    await prisma.contest.update({ where: { id: seeded.ownerEntry.contestId }, data: { status: 'COMPLETED' } });
    await inactivateOwnerTeam(seeded);

    const response = await app.inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(admin.headers),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'SQUAD_DELETE_HAS_RESULTS' } });
    await expect(prisma.squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.not.toBeNull();
    await expect(prisma.contestEntryStanding.count({ where: { contestEntryId: seeded.ownerEntry.id } })).resolves.toBe(1);
  });
});

describe('SquadService.deleteInactiveSquad', () => {
  function squadService() {
    const prisma = getAppPrisma();
    return new SquadService({ closedYears: integrationAdapters().leagueChampionshipYears, cups: integrationAdapters().cups, now: () => new Date(),
      squads: new PrismaSquadRepository(prisma, rowLocksOver(prisma)),
      squadMemberships: new PrismaSquadMembershipRepository(prisma, rowLocksOver(prisma)),
      leagueMemberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache, rowLocksOver(prisma)),
      users: new PrismaUserRepository(prisma, rowLocksOver(prisma)),
      standings: integrationAdapters(prisma).contestEntryStandings,
      squadOwnerInvitations: new PrismaSquadOwnerInvitationRepository(prisma),
    });
  }

  it('[leaves-others] deletes the inactive team\'s picks, entries, owner invitations, ownership rows and the team itself, leaving another team\'s entry and pick', async () => {
    const prisma = getPrisma();
    const seeded = await seedLeagueWithContestHistory();
    await inactivateOwnerTeam(seeded);

    await asWriteRoute(() => squadService().deleteInactiveSquad(seeded.league.id, seeded.ownerSquad.id, seeded.commissioner.user.id));

    await expect(prisma.squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.toBeNull();
    await expect(prisma.contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
    await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.ownerEntry.id } })).resolves.toBe(0);
    await expect(prisma.squadOwnerInvitation.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
    await expect(prisma.squadMembership.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
    await expect(prisma.contestEntry.count({ where: { squadId: seeded.commissionerSquad.id } })).resolves.toBe(1);
    await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.commissionerEntry.id } })).resolves.toBe(1);
  });
});

describe('SquadRepository', () => {
  describe('deleteSquadCascade', () => {
    it('[leaves-others] deletes the team\'s picks, entries, owner invitations, ownership rows and the team, leaving another team\'s entry and pick', async () => {
      const prisma = getPrisma();
      const seeded = await seedLeagueWithContestHistory();
      await inactivateOwnerTeam(seeded);

      await expect(asWriteRoute(() => integrationAdapters().squads.deleteSquadCascade(seeded.ownerSquad.id))).resolves.toBe(true);

      await expect(prisma.squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.toBeNull();
      await expect(prisma.contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
      await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.ownerEntry.id } })).resolves.toBe(0);
      await expect(prisma.squadOwnerInvitation.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
      await expect(prisma.squadMembership.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
      await expect(prisma.squad.findUnique({ where: { id: seeded.commissionerSquad.id } })).resolves.not.toBeNull();
      await expect(prisma.contestEntry.count({ where: { squadId: seeded.commissionerSquad.id } })).resolves.toBe(1);
      await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.commissionerEntry.id } })).resolves.toBe(1);
      await expect(prisma.squadMembership.count({ where: { squadId: seeded.commissionerSquad.id } })).resolves.toBeGreaterThan(0);
    });
  });

  describe('lockEnteredContests', () => {
    it('waits while another transaction holds the row lock of a contest the team entered, and goes on once it commits', async () => {
      const seeded = await seedLeagueWithContestHistory();
      const holder = holdContestLocks(getPrisma(), [seeded.ownerEntry.contestId]);
      const holderPid = await holder.ready;

      const locking = asWriteRoute(() => integrationAdapters().squads.lockEnteredContests(seeded.ownerSquad.id));
      await waitUntilBlockedBy(getPrisma(), holderPid);
      await holder.release();

      await expect(locking).resolves.toBeUndefined();
    });

    it('takes the team\'s row before any contest row, the one lock order, so it waits on a held team row while holding no contest', async () => {
      const seeded = await seedLeagueWithContestHistory();
      const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${seeded.ownerSquad.id}::uuid FOR UPDATE`);
      const holderPid = await holder.ready;

      const locking = asWriteRoute(() => integrationAdapters().squads.lockEnteredContests(seeded.ownerSquad.id));
      await waitUntilBlockedBy(getPrisma(), holderPid);
      // While it waits on the team, the contest it entered is free for a draw to take.
      const contestFree = holdContestLocks(getPrisma(), [seeded.ownerEntry.contestId]);
      await contestFree.ready;
      await contestFree.release();
      await holder.release();

      await expect(locking).resolves.toBeUndefined();
    });
  });
});

describe('A team\'s new entry and its delete at the same moment (#3532)', () => {
  it('takes the team before the contest for a new entry, as the delete does, so the two take turns instead of deadlocking: the entry lands, then the delete removes the team with it', async () => {
    const seeded = await seedLeagueWithContestHistory();
    await inactivateOwnerTeam(seeded);
    const admin = await createTestUser({ isRootAdmin: true });
    const { contestId } = seeded.ownerEntry;
    const contestSeasonSlotIds = await entrySlotIdsOfRow(getPrisma(), contestId);
    // Another writer holds the contest, so both make every read they make before it.
    const holder = holdContestLocks(getPrisma(), [contestId]);
    const holderPid = await holder.ready;

    // The entry waits first, so it takes the contest first once the holder lets go.
    const entry = asWriteRoute(() => integrationAdapters().contestEntries.create(
      { contestId, squadId: seeded.ownerSquad.id, nameOf: (n) => `Second ${String(n)}`, contestSeasonSlotIds },
      { entriesPerContest: () => null, entriesPerSquad: null },
    ));
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = getApp().inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(admin.headers),
    });
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [created, deleted] = await Promise.allSettled([entry, deletion]);

    expect(created).toMatchObject({ status: 'fulfilled', value: { status: 'created' } });
    expect(deleted).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.toBeNull();
    await expect(getPrisma().contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
  });

  it('answers squadGone for a new entry that waited on the team while its delete committed, before taking the contest, writing no entry', async () => {
    const seeded = await seedLeagueWithContestHistory();
    await inactivateOwnerTeam(seeded);
    const admin = await createTestUser({ isRootAdmin: true });
    const { contestId } = seeded.ownerEntry;
    const contestSeasonSlotIds = await entrySlotIdsOfRow(getPrisma(), contestId);
    // Another writer holds the team, so both make every read they make before it.
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${seeded.ownerSquad.id}::uuid FOR UPDATE`);
    const holderPid = await holder.ready;

    // The delete waits first, so it takes the team first once the holder lets go.
    const deletion = getApp().inject({
      method: 'DELETE',
      url: API_ROUTES.squads.detail(seeded.league.id, seeded.ownerSquad.id),
      headers: withoutJsonBodyHeaders(admin.headers),
    });
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const entry = asWriteRoute(() => integrationAdapters().contestEntries.create(
      { contestId, squadId: seeded.ownerSquad.id, nameOf: (n) => `Second ${String(n)}`, contestSeasonSlotIds },
      { entriesPerContest: () => null, entriesPerSquad: null },
    ));
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleted, created] = await Promise.allSettled([deletion, entry]);

    expect(deleted).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    expect(created).toEqual({ status: 'fulfilled', value: { status: 'squadGone' } });
    await expect(getPrisma().squad.findUnique({ where: { id: seeded.ownerSquad.id } })).resolves.toBeNull();
    await expect(getPrisma().contestEntry.count({ where: { contestId, squadId: seeded.ownerSquad.id } })).resolves.toBe(0);
  });
});

describe('ContestEntryStandingRepository', () => {
  describe('countFinishedPlacesOfSquad', () => {
    it('counts the team\'s places in COMPLETED contests only, and not another team\'s', async () => {
      const prisma = getPrisma();
      const seeded = await seedLeagueWithContestHistory();
      const standings = integrationAdapters().contestEntryStandings;

      await expect(standings.countFinishedPlacesOfSquad(seeded.ownerSquad.id)).resolves.toBe(0);
      await prisma.contest.update({ where: { id: seeded.ownerEntry.contestId }, data: { status: 'COMPLETED' } });

      await expect(standings.countFinishedPlacesOfSquad(seeded.ownerSquad.id)).resolves.toBe(1);
      await expect(standings.countFinishedPlacesOfSquad(randomUUID())).resolves.toBe(0);
    });
  });
});

describe('Deleting a team lands whole or not at all', () => {
  it('keeps the team\'s entries, picks and ownership rows when the team row\'s own delete is refused last', async () => {
    const prisma = getPrisma();
    const seeded = await seedLeagueWithContestHistory();
    await inactivateOwnerTeam(seeded);
    const squads = asWriteRouteCalls(new SquadService({ closedYears: integrationAdapters().leagueChampionshipYears, cups: integrationAdapters().cups, now: () => new Date(),
      squads: integrationAdapters().squads,
      squadMemberships: integrationAdapters().squadMemberships,
      leagueMemberships: integrationAdapters().leagueMemberships,
      users: integrationAdapters().users,
      standings: integrationAdapters().contestEntryStandings,
      squadOwnerInvitations: integrationAdapters().squadOwnerInvitations,
    }));

    await expect(whileTableRefuses(prisma, 'squads', 'DELETE', () =>
      squads.deleteInactiveSquad(seeded.league.id, seeded.ownerSquad.id, seeded.commissioner.user.id))).rejects.toThrow('test refuses DELETE on squads');

    await expect(prisma.contestEntry.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBe(1);
    await expect(prisma.contestEntryPick.count({ where: { entryId: seeded.ownerEntry.id } })).resolves.toBe(1);
    await expect(prisma.squadMembership.count({ where: { squadId: seeded.ownerSquad.id } })).resolves.toBeGreaterThan(0);
  });
});

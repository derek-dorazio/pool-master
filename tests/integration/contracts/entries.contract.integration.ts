/**
 * The entries' contract: the entry, pick and standings reads of the in-memory contest world, and
 * the league people reads it implements too, the same cases against their Prisma adapters
 * (rules/testing-rules.md §2 *In-memory fakes*). Entries are made through the port's own create on
 * both targets. Reads that span every league (active leagues) are asserted on this case's rows.
 */
import { asOwnerTransaction } from '../../support/prisma-double';
import { randomUUID } from 'node:crypto';
import type {
  ContestEntryRepository,
  ContestRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestEntrySlotStandingWrite,
  ContestEntryStandingWrite,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import { RosterPickPool } from '@poolmaster/shared/db';
import { LeagueStatus,
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  LeagueMembershipStatus,
  LeagueRole,
  RosterPickResult,
  SquadMembershipStatus,
  SquadStatus,
  SurvivorWeekCause,
  SurvivorWeekOutcome,
  entrySlotIdsOf,
  type ContestWithDraw,
  type SettledSurvivorWeekOutcome,
} from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { takenKeyOf, UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { asWriteRoute, asWriteRouteCalls, cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { writeEntryTiebreaker } from '../../../packages/core-api/src/adapters/contest-entry-slot-status';
import { expectSameStatementCount } from '../query-scaling';
import { describeRepositoryContract } from '../repository-contract';
import { seedContest, seedEvent } from './postgres-rows';
import { seasonTeamIdOf } from '../../support/season-team';
import type { EntriesWithSquads } from '../../../packages/core-api/src/modules/contest-entries';
import type { RosterPicks } from '../../../packages/core-api/src/modules/contest-entry-picks';

interface EntriesWorld {
  contests: Pick<ContestRepository, 'findCurrentEnteredBySquad'>;
  entries: ContestEntryRepository;
  entriesWithSquads: EntriesWithSquads;
  picks: Pick<RosterPicks, 'findByEntriesWithParticipant' | 'findByEntriesInEvent'>;
  standings: ContestEntryStandingRepository;
  slotStandings: ContestEntrySlotStandingRepository;
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquad' | 'findBySquads' | 'findBySquadAndUser' | 'findByLeagueAndUser'>;
  squads: Pick<SquadRepository, 'countActiveByLeague' | 'findNames' | 'findNameWithOwners'>;
  leagues: Pick<LeagueRepository, 'findPage'>;
  users: Pick<UserRepository, 'findByIds' | 'findActiveByLeague' | 'findActiveCommissioners' | 'findActiveCommissionersAnd' | 'findActiveMembersAmong'>;
  league(options?: { isActive?: boolean }): Promise<string>;
  user(name?: { firstName: string; lastName: string }): Promise<string>;
  member(leagueId: string, userId: string, options?: { status?: LeagueMembershipStatus; role?: LeagueRole; joinedAt?: Date }): Promise<string>;
  squad(leagueId: string, name?: string, status?: SquadStatus): Promise<string>;
  seat(squadId: string, leagueId: string, userId: string, options?: { status?: SquadMembershipStatus; joinedAt?: Date }): Promise<string>;
  /** A contest on two events of its own, each its own slot. */
  contest(leagueId: string, options?: { status?: ContestStatus }): Promise<{ contest: ContestWithDraw; eventIds: [string, string] }>;
  submit(entryId: string, contestSeasonSlotId: string): Promise<void>;
  /** A pick of a new field row of the event. */
  pick(entryId: string, sportEventId: string): Promise<string>;
  /** A pick of a new Season team, as a contest picking for a whole Season holds. */
  seasonPick(entryId: string, sportEventId: string): Promise<string>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NO_LIMITS = { entriesPerContest: () => null, entriesPerSquad: null };
const JOINED = new Date('2026-09-01T00:00:00.000Z');
const day = (n: number) => new Date(JOINED.getTime() + n * 24 * 60 * 60 * 1000);
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const tag = () => randomUUID().slice(0, 8);
/** Rows a read answers in no order, put in one. */
const byId = <Row extends { id: string }>(rows: readonly Row[]) => [...rows].sort((left, right) => left.id.localeCompare(right.id));

async function postgresWorld(): Promise<EntriesWorld> {
  const prisma = getPrisma();
  const app = getAppPrisma();
  const contests = asWriteRouteCalls(integrationAdapters().contests);
  return {
    contests,
    entries: asWriteRouteCalls(integrationAdapters(app).contestEntries),
    entriesWithSquads: integrationAdapters(app).entriesWithSquads,
    picks: asWriteRouteCalls(integrationAdapters(app).rosterPicks),
    standings: asWriteRouteCalls(integrationOwners(app).contests.contestEntryStandings),
    slotStandings: asWriteRouteCalls(integrationOwners(app).contests.contestEntrySlotStandings),
    memberships: asWriteRouteCalls(integrationAdapters(app).leagueMemberships),
    squadMemberships: asWriteRouteCalls(integrationAdapters(app).squadMemberships),
    squads: asWriteRouteCalls(integrationAdapters(app).squads),
    leagues: asWriteRouteCalls(integrationAdapters(app).leagues),
    users: asWriteRouteCalls(integrationAdapters(app).users),
    league: async ({ isActive = true } = {}) => {
      await tick();
      const suffix = tag().toUpperCase();
      const { id } = await prisma.league.create({ data: { cupName: 'Contract Cup', leagueCode: `CEN${suffix}`, name: `Contract Entries ${suffix}` } });
      // Inactivated through its owner's move, as a league is (testing-rules §1B).
      if (!isActive) await asWriteRouteCalls(integrationAdapters(app).leagues).inactivate(id);
      return id;
    },
    user: async (name) => {
      const made = await createTestUser({ displayName: `Contract ${tag()}` });
      if (name) await prisma.user.update({ where: { id: made.user.id }, data: name });
      return made.user.id;
    },
    member: async (leagueId, userId, { status = LeagueMembershipStatus.ACTIVE, role = LeagueRole.MEMBER, joinedAt = JOINED } = {}) =>
      (await prisma.leagueMembership.create({ data: { leagueId, userId, status, role, joinedAt } })).id,
    squad: async (leagueId, name = `Squad ${tag()}`, status = SquadStatus.ACTIVE) => {
      const owner = (await createTestUser({ displayName: `Owner ${tag()}` })).user.id;
      return (await prisma.squad.create({ data: { leagueId, createdBy: owner, name, status } })).id;
    },
    seat: async (squadId, leagueId, userId, { status = SquadMembershipStatus.ACTIVE, joinedAt = JOINED } = {}) =>
      (await prisma.squadMembership.create({ data: { squadId, leagueId, userId, status, joinedAt } })).id,
    contest: async (leagueId, { status = ContestStatus.OPEN } = {}) => {
      const first = await seedEvent({ startDate: day(400) });
      const second = await seedEvent({ startDate: day(407) });
      const contestId = await seedContest(leagueId, [first, second], { contestType: ContestType.PICK_EM, status });
      return { contest: expectDefined(await contests.findWithDrawById(contestId) ?? undefined), eventIds: [first, second] };
    },
    submit: async (entryId, contestSeasonSlotId) => {
      await prisma.contestEntrySlot.update({ where: { contestEntryId_contestSeasonSlotId: { contestEntryId: entryId, contestSeasonSlotId } }, data: { status: ContestEntryStatus.SUBMITTED, submittedAt: JOINED } });
    },
    pick: async (entryId, sportEventId) => {
      const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueSeason: { select: { sportLeagueId: true } } } });
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueSeason.sportLeagueId, name: `Contract Golfer ${tag()}`, participantType: 'INDIVIDUAL' } });
      const fieldRow = await prisma.sportEventParticipant.create({ data: { sportEventId, participantId: participant.id } });
      await tick();
      return (await prisma.contestEntryPick.create({ data: { entryId, sportEventParticipantId: fieldRow.id } })).id;
    },
    seasonPick: async (entryId, sportEventId) => {
      const { sportLeagueSeasonId, sportLeagueSeason: { sportLeagueId } } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueSeasonId: true, sportLeagueSeason: { select: { sportLeagueId: true } } } });
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Contract Team ${tag()}`, participantType: 'TEAM' } });
      const sportLeagueSeasonTeamId = await seasonTeamIdOf(prisma, { sportLeagueId, sportLeagueSeasonId, participantId: participant.id });
      return (await prisma.contestEntrySeasonTeamPick.create({ data: { entryId, sportLeagueSeasonTeamId, isAutoPicked: true } })).id;
    },
  };
}

function inMemoryWorld(): EntriesWorld {
  const world = new InMemoryContestWorld();
  return {
    contests: world.contestRepo(),
    entries: world.entryRepo(),
    entriesWithSquads: world.entriesWithSquads(),
    picks: world.rosterPickReads(),
    standings: world.standingRepo(),
    slotStandings: world.slotStandingRepo(),
    memberships: world.membershipRepo(),
    squadMemberships: world.squadMembershipRepo(),
    squads: world.squadRepo(),
    leagues: world.leagueRepo(),
    users: world.userRepo(),
    league: async ({ isActive = true } = {}) => world.addLeague({ status: isActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE }).id,
    user: async (name) => world.addUser({ email: `contract-${tag()}@integration.test`, ...name }).id,
    member: async (leagueId, userId, { status = LeagueMembershipStatus.ACTIVE, role = LeagueRole.MEMBER, joinedAt = JOINED } = {}) =>
      world.addMember(leagueId, userId, { status, role, joinedAt }).id,
    squad: async (leagueId, name = `Squad ${tag()}`, status = SquadStatus.ACTIVE) => world.addSquad(leagueId, name, { status }).id,
    seat: async (squadId, leagueId, userId, { status = SquadMembershipStatus.ACTIVE, joinedAt = JOINED } = {}) =>
      world.addSquadMember(squadId, userId, { leagueId, status, joinedAt }).id,
    contest: async (leagueId, { status = ContestStatus.OPEN } = {}) => {
      const first = world.addSportEvent({ startDate: day(400) });
      const second = world.addSportEvent({ startDate: day(407) });
      // Each made later than the last, as the database stamps each row's createdAt.
      await tick();
      return { contest: world.addContest(leagueId, { sportEventIds: [first.id, second.id], contestType: ContestType.PICK_EM, status, createdAt: new Date() }), eventIds: [first.id, second.id] };
    },
    submit: async (entryId, contestSeasonSlotId) => {
      world.setEntrySlotStatus(entryId, contestSeasonSlotId, ContestEntryStatus.SUBMITTED, JOINED);
    },
    pick: async (entryId, sportEventId) => world.addPick(entryId, `field-${randomUUID()}`, sportEventId).id,
    // The world keeps no Season-team pick row: a saved result names it by id alone.
    seasonPick: async () => randomUUID(),
  };
}

async function enter(w: EntriesWorld, contest: ContestWithDraw, squadId: string): Promise<string> {
  const result = await w.entries.create({ contestId: contest.id, squadId, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
  if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
  await tick();
  return result.entry.id;
}

/** A standing of a format with no outputs of its own, so it fits a contest standing and a slot standing alike. */
function standing(contestId: string, contestEntryId: string, position: number | null): Omit<ContestEntryStandingWrite, 'survivor' | 'bracket'> & { survivor: null; bracket: null } {
  return { contestId, contestEntryId, position, displayPosition: position === null ? null : String(position), scoredPickCount: 0, correctPickCount: null, asOf: null, settledAt: JOINED, totalScore: null, survivor: null, bracket: null };
}

/** The same standing in one covered slot: a slot standing has no bracket row. */
function slotStanding(contestId: string, contestEntryId: string, position: number | null, contestSeasonSlotId: string): ContestEntrySlotStandingWrite {
  return { contestId, contestEntryId, contestSeasonSlotId, position, displayPosition: position === null ? null : String(position), scoredPickCount: 0, correctPickCount: null, asOf: null, settledAt: JOINED, totalScore: null, survivor: null, rosterPicks: null };
}

const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);
const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const among = (answered: readonly string[], mine: readonly string[]) => answered.filter((id) => mine.includes(id));

describeRepositoryContract<EntriesWorld>(
  'Entries',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('ContestEntryRepository.create', () => {
      it('numbers a team\'s entries in a contest from 1, a row on each slot it is given, and refuses one over the team\'s limit', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const first = await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
        const second = await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
        expect(first.status === 'created' && [first.entry.entryNumber, first.entry.name, first.entry.slots.map((slot) => slot.status)]).toEqual([1, 'Entry 1', entrySlotIdsOf(contest).map(() => ContestEntryStatus.DRAFT)]);
        expect(second.status === 'created' && second.entry.entryNumber).toBe(2);
        expect(await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: () => 'Third', contestSeasonSlotIds: [] }, { entriesPerContest: () => null, entriesPerSquad: 2 }))
          .toEqual({ status: 'squadLimitReached', entriesPerSquad: 2 });
      });

      it('answers squadGone, writing no entry, for a team that no longer exists (#3532)', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const gone = randomUUID();

        await expect(w.entries.create({ contestId: contest.id, squadId: gone, nameOf: () => 'Late', contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS))
          .resolves.toEqual({ status: 'squadGone' });
        await expect(w.entriesWithSquads.findSummariesOfAll(contest.id)).resolves.toEqual([]);
      });
    });

    describe('ContestEntryRepository.edit', () => {
      it('refuses a rename to a name another of the team\'s entries in the contest holds, case ignored, as a taken CONTEST_ENTRY_NAME key; another team may take it', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const otherSquad = await w.squad(league);
        const first = await enter(w, contest, squad);
        const second = await enter(w, contest, squad);
        const theirs = await enter(w, contest, otherSquad);
        await w.entries.edit(first, { name: 'Sunday Charge' });

        const refused: unknown = await w.entries.edit(second, { name: 'SUNDAY CHARGE' }).catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.CONTEST_ENTRY_NAME);
        await expect(w.entries.edit(first, { name: 'sunday charge' })).resolves.toMatchObject({ name: 'sunday charge' });
        await expect(w.entries.edit(theirs, { name: 'Sunday Charge' })).resolves.toMatchObject({ name: 'Sunday Charge' });
      });
    });

    describe('ContestEntryRepository.create', () => {
      it('refuses a new entry whose name the team already gave another entry of the contest as a taken CONTEST_ENTRY_NAME key', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const first = await enter(w, contest, squad);
        await w.entries.edit(first, { name: 'Entry 2' });

        const refused: unknown = await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS)
          .catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.CONTEST_ENTRY_NAME);
      });
    });

    describe('ContestEntryRepository.findByContest', () => {
      it('answers the contest\'s entries oldest first, with no team name, not another contest\'s', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const first = await enter(w, contest, squad);
        const second = await enter(w, contest, await w.squad(league));
        await enter(w, other, squad);
        const rows = await w.entries.findByContest(contest.id);
        expect(ids(rows)).toEqual([first, second]);
        expect(rows.some((row) => 'squadName' in row)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findEntrants', () => {
      it('answers each entry of the contest submitted on any slot once, with its team, not a draft or another contest\'s', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const onBoth = await enter(w, contest, squad);
        const onSecond = await enter(w, contest, squad);
        await enter(w, contest, squad);
        const elsewhere = await enter(w, other, squad);
        const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        await w.submit(onBoth, expectDefined(first));
        await w.submit(onBoth, expectDefined(second));
        await w.submit(onSecond, expectDefined(second));
        await w.submit(elsewhere, expectDefined(entrySlotIdsOf(other)[0]));
        expect(byId(await w.entries.findEntrants(contest.id))).toEqual(byId([{ id: onBoth, squadId: squad }, { id: onSecond, squadId: squad }]));
      });
    });

    describe('ContestEntryRepository.findEntrantsOfSlot', () => {
      it('answers the entries submitted on that slot, with their team, not one submitted on the contest\'s other slot or a draft', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const onFirst = await enter(w, contest, squad);
        const onSecond = await enter(w, contest, squad);
        await enter(w, contest, squad);
        const [first, second] = entrySlotIdsOf(contest);
        await w.submit(onFirst, expectDefined(first));
        await w.submit(onSecond, expectDefined(second));
        expect(await w.entries.findEntrantsOfSlot(expectDefined(first))).toEqual([{ id: onFirst, squadId: squad }]);
      });
    });

    describe('ContestEntryRepository.findWithTiebreakerGuessOnSlot', () => {
      it('answers the entries with a guess on that slot, submitted or not, with their team, not one with no guess or a guess on another slot only', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        const guessing = async (contestSeasonSlotIds: string[], tiebreakerValue: number) => {
          const made = await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds, tiebreakerValue }, NO_LIMITS);
          if (made.status !== 'created') throw new Error(`seed: entry refused (${made.status})`);
          return made.entry.id;
        };
        const guessedZero = await guessing([expectDefined(first)], 0);
        const guessedAndSubmitted = await guessing([expectDefined(first)], 41);
        await w.submit(guessedAndSubmitted, expectDefined(first));
        await guessing([expectDefined(second)], 41);
        await enter(w, contest, squad);
        expect(byId(await w.entries.findWithTiebreakerGuessOnSlot(expectDefined(first))))
          .toEqual(byId([{ id: guessedZero, squadId: squad }, { id: guessedAndSubmitted, squadId: squad }]));
      });
    });

    describe('ContestEntryRepository.findToDeal', () => {
      it('answers the contest\'s entries with no team name, not another contest\'s', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const first = await enter(w, contest, squad);
        const second = await enter(w, contest, await w.squad(league));
        await enter(w, other, squad);
        const rows = await w.entries.findToDeal(contest.id);
        expect([...ids(rows)].sort()).toEqual([first, second].sort());
        expect(rows.some((row) => 'squadName' in row)).toBe(false);
      });
    });

    /** Three entries of two teams, made out of number order: one submitted on each of the contest's slots, and a draft. */
    async function boardOfThree(w: EntriesWorld) {
      const league = await w.league();
      const { contest } = await w.contest(league);
      const squad = await w.squad(league, 'Birdies');
      const draft = await enter(w, contest, squad);
      const onFirst = await enter(w, contest, squad);
      const onSecond = await enter(w, contest, await w.squad(league, 'Eagles'));
      const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
      await w.submit(onFirst, expectDefined(first));
      await w.submit(onSecond, expectDefined(second));
      const { contest: other } = await w.contest(league);
      await w.submit(await enter(w, other, squad), expectDefined(entrySlotIdsOf(other)[0]));
      return { contest, first: expectDefined(first), draft, onFirst, onSecond };
    }

    describe('EntriesWithSquads.findOnRosterBoard', () => {
      it('answers the contest\'s submitted entries by entry number, each with its team\'s name, not one that never submitted', async () => {
        const w = world();
        const { contest, onFirst, onSecond } = await boardOfThree(w);
        expect((await w.entriesWithSquads.findOnRosterBoard(contest.id)).map((row) => [row.id, row.squadName])).toEqual([[onSecond, 'Eagles'], [onFirst, 'Birdies']]);
      });
    });

    describe('EntriesWithSquads.findSubmittedForSlot', () => {
      it('answers the entries submitted on that slot with their team\'s name, not a draft or one submitted on another slot', async () => {
        const w = world();
        const { contest, first, onFirst } = await boardOfThree(w);
        expect((await w.entriesWithSquads.findSubmittedForSlot(contest.id, first)).map((row) => [row.id, row.squadName])).toEqual([[onFirst, 'Birdies']]);
      });
    });

    describe('ContestEntryRepository.findSubmittedOfSlot', () => {
      it('answers the entries submitted on that slot with no team name, not a draft or one submitted on another slot', async () => {
        const w = world();
        const { contest, first, onFirst } = await boardOfThree(w);
        const rows = await w.entries.findSubmittedOfSlot(contest.id, first);
        expect(ids(rows)).toEqual([onFirst]);
        expect(rows.some((row) => 'squadName' in row)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findSubmitted', () => {
      it('answers the entries submitted on any slot by entry number, with no team name, not one that submitted none', async () => {
        const w = world();
        const { contest, onFirst, onSecond } = await boardOfThree(w);
        const rows = await w.entries.findSubmitted(contest.id);
        expect(ids(rows)).toEqual([onSecond, onFirst]);
        expect(rows.some((row) => 'squadName' in row)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findNamesByContest', () => {
      it('answers every entry of the contest by entry number with its number, name and team id, and nothing else', async () => {
        const w = world();
        const { contest, draft, onFirst, onSecond } = await boardOfThree(w);
        const rows = await w.entries.findNamesByContest(contest.id);
        expect(rows.map((row) => [row.id, row.entryNumber])).toEqual([[draft, 1], [onSecond, 1], [onFirst, 2]]);
        expect(rows.map((row) => Object.keys(row).sort())).toEqual(rows.map(() => ['entryNumber', 'id', 'name', 'squadId']));
      });
    });

    describe('ContestEntryRepository.findNameInContest', () => {
      it('answers the one entry with its number, name and team id and nothing else, and null when the contest asked about is not its own', async () => {
        const w = world();
        const [{ contest, onFirst }, other] = [await boardOfThree(w), await boardOfThree(w)];
        const row = await w.entries.findNameInContest(contest.id, onFirst);
        expect(row).toEqual((await w.entries.findNamesByContest(contest.id)).find((entry) => entry.id === onFirst));
        expect(await w.entries.findNameInContest(other.contest.id, onFirst)).toBeNull();
      });
    });

    describe('EntriesWithSquads.findNamesByContestWithSquad', () => {
      it('answers every entry of the contest by entry number with its team\'s name and no slot row', async () => {
        const w = world();
        const { contest, draft, onFirst, onSecond } = await boardOfThree(w);
        const rows = await w.entriesWithSquads.findNamesByContestWithSquad(contest.id);
        expect(rows.map((row) => [row.id, row.squadName])).toEqual([[draft, 'Birdies'], [onSecond, 'Eagles'], [onFirst, 'Birdies']]);
        expect(rows.some((row) => 'slots' in row)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findToRemind', () => {
      it('answers every entry of the contest with its team and its status on each slot, and no name', async () => {
        const w = world();
        const { contest, first, draft, onFirst, onSecond } = await boardOfThree(w);
        const rows = await w.entries.findToRemind(contest.id);
        expect([...ids(rows)].sort()).toEqual([draft, onFirst, onSecond].sort());
        expect(rows.find((row) => row.id === onFirst)?.slots.find((slot) => slot.contestSeasonSlotId === first)).toEqual({ contestSeasonSlotId: first, status: 'SUBMITTED' });
        expect(rows.some((row) => 'name' in row)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findListedTo', () => {
      it('[with-squad] answers a viewer with a team the contest\'s submitted entries and that team\'s own drafts, by entry number, each with whether it has entered and no team name', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const mine = await w.squad(league, 'Mine');
        const theirs = await w.squad(league, 'Theirs');
        const [slot] = entrySlotIdsOf(contest);
        const myDraft = await enter(w, contest, mine);
        const theirSubmitted = await enter(w, contest, theirs);
        const theirDraft = await enter(w, contest, theirs);
        await w.submit(theirSubmitted, expectDefined(slot));
        const { contest: other } = await w.contest(league);
        const elsewhere = await enter(w, other, mine);
        await w.submit(elsewhere, expectDefined(entrySlotIdsOf(other)[0]));

        const rows = await w.entries.findListedTo(contest.id, mine);

        expect(rows.map((row) => [row.id, row.squadId, row.hasEntered])).toEqual([[myDraft, mine, false], [theirSubmitted, theirs, true]]);
        expect(ids(rows)).not.toContain(theirDraft);
        expect(Object.keys(expectDefined(rows[0])).sort(byText)).toEqual(['hasEntered', 'id', 'name', 'squadId']);
      });

      it('[no-squad] answers a viewer with no team only the submitted entries, a draft of any team left out', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const draft = await enter(w, contest, squad);
        const submitted = await enter(w, contest, squad);
        await w.submit(submitted, expectDefined(entrySlotIdsOf(contest)[0]));

        const rows = await w.entries.findListedTo(contest.id, null);

        expect(ids(rows)).toEqual([submitted]);
        expect(ids(rows)).not.toContain(draft);
      });
    });

    describe('EntriesWithSquads.findSummariesOfAll', () => {
      it('answers every entry of the contest, drafts of every team included, by entry number, each with its team\'s name and nothing of its status', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const one = await w.squad(league, 'One');
        const two = await w.squad(league, 'Two');
        const firstOfOne = await enter(w, contest, one);
        const secondOfOne = await enter(w, contest, one);
        const firstOfTwo = await enter(w, contest, two);
        await w.submit(firstOfTwo, expectDefined(entrySlotIdsOf(contest)[0]));
        const elsewhere = await enter(w, (await w.contest(league)).contest, one);

        const rows = await w.entriesWithSquads.findSummariesOfAll(contest.id);

        expect(rows.map((row) => [row.id, row.squadId, row.squadName])).toEqual([[firstOfOne, one, 'One'], [firstOfTwo, two, 'Two'], [secondOfOne, one, 'One']]);
        expect(ids(rows)).not.toContain(elsewhere);
        expect(Object.keys(expectDefined(rows[0])).sort(byText)).toEqual(['id', 'name', 'squadId', 'squadName']);
      });
    });

    describe('ContestEntryRepository.findOnRosterBoards', () => {
      it('answers the asked contests\' submitted entries, and a draft with a settled result saved, contest by contest in id order, each by entry number, with no team name', async () => {
        const w = world();
        const [one, two, notAsked] = [await boardOfThree(w), await boardOfThree(w), await boardOfThree(w)];
        await w.slotStandings.upsertMany(one.contest.id, [one.first], [slotStanding(one.contest.id, one.draft, 1, one.first)], []);

        const rows = await w.entries.findOnRosterBoards([one.contest.id, two.contest.id]);

        const onBoard = new Map([[one.contest.id, [one.draft, one.onSecond, one.onFirst]], [two.contest.id, [two.onSecond, two.onFirst]]]);
        expect(ids(rows)).toEqual([one.contest.id, two.contest.id].sort(byText).flatMap((id) => onBoard.get(id) ?? []));
        expect(ids(rows)).not.toContain(notAsked.onFirst);
        expect(rows.some((row) => 'squadName' in row)).toBe(false);
        await expect(w.entries.findOnRosterBoards([])).resolves.toEqual([]);
      });
    });

    describe('EntriesWithSquads.findSubmittedWithSquad', () => {
      it('answers the entries that submitted any slot by entry number, each with its team\'s name, leaving out one that submitted none', async () => {
        const w = world();
        const { contest, draft, onFirst, onSecond } = await boardOfThree(w);
        const rows = await w.entriesWithSquads.findSubmittedWithSquad(contest.id);
        expect(rows.map((row) => [row.id, row.squadName])).toEqual([[onSecond, 'Eagles'], [onFirst, 'Birdies']]);
        expect(ids(rows)).not.toContain(draft);
      });
    });

    describe('ContestEntryRepository.findSubmittedOfContests', () => {
      it('answers only the asked contests\' entries that submitted any slot, contest by contest in id order', async () => {
        const w = world();
        const [one, two, notAsked] = [await boardOfThree(w), await boardOfThree(w), await boardOfThree(w)];
        const rows = await w.entries.findSubmittedOfContests([one.contest.id, two.contest.id]);
        expect(ids(rows)).toEqual([one, two]
          .sort((left, right) => byText(left.contest.id, right.contest.id))
          .flatMap((board) => [board.onSecond, board.onFirst]));
        expect(ids(rows)).not.toContain(notAsked.onFirst);
      });
    });

    describe('ContestEntryRepository.isEntryOfSquad', () => {
      it('answers yes for the team\'s own entry in the contest, no for another team\'s, another contest\'s or an unknown one', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: otherContest } = await w.contest(league);
        const squad = await w.squad(league);
        const otherSquad = await w.squad(league);
        const own = await enter(w, contest, squad);
        expect(await w.entries.isEntryOfSquad(own, contest.id, squad)).toBe(true);
        expect(await w.entries.isEntryOfSquad(own, contest.id, otherSquad)).toBe(false);
        expect(await w.entries.isEntryOfSquad(own, otherContest.id, squad)).toBe(false);
        expect(await w.entries.isEntryOfSquad(randomUUID(), contest.id, squad)).toBe(false);
      });
    });

    describe('ContestEntryRepository.findIdsByContestAndSquad', () => {
      it('answers the ids of the team\'s entries in the contest by entry number', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const first = await enter(w, contest, squad);
        await enter(w, contest, await w.squad(league));
        const second = await enter(w, contest, squad);
        expect(await w.entries.findIdsByContestAndSquad(contest.id, squad)).toEqual([first, second]);
      });
    });

    describe('ContestRepository.findCurrentEnteredBySquad', () => {
      it('answers the current contests the team is in, newest first and once each however many entries, each as its pick windows read it with its covered slots in play order, not one only another team is in', async () => {
        const w = world();
        const league = await w.league();
        const { contest: older } = await w.contest(league);
        const { contest: newer } = await w.contest(league);
        const { contest: othersOnly } = await w.contest(league);
        await w.contest(league);
        const [squad, other] = [await w.squad(league), await w.squad(league)];
        await enter(w, older, squad);
        await enter(w, older, squad);
        await enter(w, newer, squad);
        await enter(w, newer, other);
        await enter(w, othersOnly, other);

        const answered = await w.contests.findCurrentEnteredBySquad(squad);

        // Each as its pick windows read it: the contest's row, its league's status and its covered slots with their statuses and locks.
        const entered = ({ id, status, contestType, leagueStatus, drawnAt, coveredSlots }: ContestWithDraw) => ({
          id, status, contestType, leagueStatus, drawnAt,
          coveredSlots: coveredSlots.map(({ contestSeasonSlotId, seasonSlotId, sportEventId, status: slotStatus, locksAt }) => ({ contestSeasonSlotId, seasonSlotId, sportEventId, status: slotStatus, locksAt })),
        });
        expect(answered.map(entered)).toEqual([newer, older].map(entered));
        expect(answered.map((contest) => contest.status)).toEqual([ContestStatus.OPEN, ContestStatus.OPEN]);
        expect(expectDefined(answered[0]).coveredSlots).toHaveLength(2);
      });

      it('leaves out a contest still in Set up, so a member\'s own entries never name one', async () => {
        const w = world();
        const league = await w.league();
        const { contest: open } = await w.contest(league);
        const { contest: inSetUp } = await w.contest(league, { status: ContestStatus.DRAFT });
        const squad = await w.squad(league);
        await enter(w, open, squad);
        await enter(w, inSetUp, squad);

        expect((await w.contests.findCurrentEnteredBySquad(squad)).map((contest) => contest.id)).toEqual([open.id]);
      });
    });

    describe('ContestEntryRepository.findBySquadAndContests', () => {
      it('answers the team\'s entries in the contests named, contest by contest in id order, each by entry number', async () => {
        const w = world();
        const league = await w.league();
        const { contest: one } = await w.contest(league);
        const { contest: two } = await w.contest(league);
        const squad = await w.squad(league);
        const oneFirst = await enter(w, one, squad);
        const twoFirst = await enter(w, two, squad);
        const oneSecond = await enter(w, one, squad);
        await enter(w, one, await w.squad(league));
        await enter(w, (await w.contest(league)).contest, squad);
        const byContest = new Map([[one.id, [oneFirst, oneSecond]], [two.id, [twoFirst]]]);
        expect(ids(await w.entries.findBySquadAndContests(squad, [one.id, two.id]))).toEqual([one.id, two.id].sort(byText).flatMap((id) => byContest.get(id) ?? []));
      });
    });

    describe('ContestEntryRepository.countByContests', () => {
      it('counts every entry each contest named holds, drafts included, answering zero for one with none and leaving out a contest not named', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const { contest: empty } = await w.contest(league);
        const { contest: notNamed } = await w.contest(league);
        const squad = await w.squad(league);
        await w.submit(await enter(w, contest, squad), expectDefined(entrySlotIdsOf(contest)[0]));
        await enter(w, contest, await w.squad(league));
        await enter(w, other, squad);
        await enter(w, notNamed, squad);
        expect(await w.entries.countByContests([contest.id, other.id, empty.id])).toEqual(new Map([[contest.id, 2], [other.id, 1], [empty.id, 0]]));
      });
    });

    describe('ContestEntryRepository.countAllOfContest', () => {
      it('counts every entry one contest holds, drafts included, leaving out another contest\'s and answering zero for one with none', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const { contest: empty } = await w.contest(league);
        const squad = await w.squad(league);
        await w.submit(await enter(w, contest, squad), expectDefined(entrySlotIdsOf(contest)[0]));
        await enter(w, contest, await w.squad(league));
        await enter(w, other, squad);
        expect(await w.entries.countAllOfContest(contest.id)).toBe(2);
        expect(await w.entries.countAllOfContest(empty.id)).toBe(0);
      });
    });

    describe('ContestEntryRepository.countNeverSubmitted', () => {
      it('counts only the entries of one contest that submitted none of its slots, leaving out another contest\'s and answering zero for one with none', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const { contest: empty } = await w.contest(league);
        const squad = await w.squad(league);
        // One in on its first slot alone is in; the same team's entry in the other contest never submitted.
        await w.submit(await enter(w, contest, squad), expectDefined(entrySlotIdsOf(contest)[0]));
        await enter(w, contest, await w.squad(league));
        await enter(w, contest, await w.squad(league));
        await enter(w, other, squad);
        expect(await w.entries.countNeverSubmitted(contest.id)).toBe(2);
        expect(await w.entries.countNeverSubmitted(other.id)).toBe(1);
        expect(await w.entries.countNeverSubmitted(empty.id)).toBe(0);
      });
    });

    describe('RosterPicks.findByEntriesWithParticipant', () => {
      it('answers the entries\' picks in the order picked, narrowed to one event when asked', async () => {
        const w = world();
        const league = await w.league();
        const { contest, eventIds: [first, second] } = await w.contest(league);
        const squad = await w.squad(league);
        const entry = await enter(w, contest, squad);
        const other = await enter(w, contest, squad);
        const picked = [await w.pick(entry, first), await w.pick(other, second), await w.pick(entry, second)];
        await w.pick(await enter(w, contest, squad), first);
        expect(ids(await w.picks.findByEntriesWithParticipant([entry, other], [first, second]))).toEqual(picked);
        expect(await w.picks.findByEntriesWithParticipant([], [first, second])).toEqual([]);
      });

      it('answers only the asked entries\' picks in the asked event, leaving out another entry\'s pick there and the entry\'s own pick in another event', async () => {
        const w = world();
        const league = await w.league();
        const { contest, eventIds: [first, second] } = await w.contest(league);
        const squad = await w.squad(league);
        const entry = await enter(w, contest, squad);
        const other = await enter(w, contest, squad);
        const inFirst = await w.pick(entry, first);
        const otherInSecond = await w.pick(other, second);
        await w.pick(entry, second);
        await w.pick(other, first);

        expect(ids(await w.picks.findByEntriesInEvent([other], second, RosterPickPool.EVENT_FIELD))).toEqual([otherInSecond]);
        expect(ids(await w.picks.findByEntriesInEvent([entry], first, RosterPickPool.EVENT_FIELD))).toEqual([inFirst]);
      });
    });

    describe('RosterPicks.findByEntriesInEvent', () => {
      it('answers the entries\' field-row picks in one event in the order picked, leaving another event\'s and another entry\'s out', async () => {
        const w = world();
        const league = await w.league();
        const { contest, eventIds: [first, second] } = await w.contest(league);
        const squad = await w.squad(league);
        const entry = await enter(w, contest, squad);
        const other = await enter(w, contest, squad);
        const picked = [await w.pick(entry, first), await w.pick(other, second), await w.pick(entry, second)];
        await w.pick(await enter(w, contest, squad), second);
        expect(ids(await w.picks.findByEntriesInEvent([entry, other], second, RosterPickPool.EVENT_FIELD))).toEqual([picked[1], picked[2]]);
        expect(await w.picks.findByEntriesInEvent([], second, RosterPickPool.EVENT_FIELD)).toEqual([]);
      });
    });

    describe('ContestEntryStandingRepository.findByContest', () => {
      it('answers the contest\'s standings best first, an unplaced entry last', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const [first, second, unplaced] = [await enter(w, contest, squad), await enter(w, contest, squad), await enter(w, contest, squad)];
        await w.standings.upsertMany(contest.id, [standing(contest.id, unplaced, null), standing(contest.id, second, 2), standing(contest.id, first, 1)]);
        await w.standings.upsertMany(other.id, [standing(other.id, await enter(w, other, squad), 1)]);
        expect((await w.standings.findByContest(contest.id)).map((row) => row.contestEntryId)).toEqual([first, second, unplaced]);
      });
    });

    describe('ContestEntryStandingRepository.findWinnersByContests', () => {
      it('answers each named contest\'s first-placed entries by contest, then entry number', async () => {
        const w = world();
        const league = await w.league();
        const { contest: one } = await w.contest(league);
        const { contest: two } = await w.contest(league);
        const squad = await w.squad(league);
        const [oneA, oneB, oneC] = [await enter(w, one, squad), await enter(w, one, squad), await enter(w, one, squad)];
        const twoA = await enter(w, two, squad);
        await w.standings.upsertMany(one.id, [standing(one.id, oneB, 1), standing(one.id, oneA, 1), standing(one.id, oneC, 3)]);
        await w.standings.upsertMany(two.id, [standing(two.id, twoA, 1)]);
        const winners = new Map([[one.id, ['Entry 1', 'Entry 2']], [two.id, ['Entry 1']]]);
        expect((await w.standings.findWinnersByContests([one.id, two.id])).map((row) => [row.contestId, row.entryName]))
          .toEqual([one.id, two.id].sort(byText).flatMap((id) => (winners.get(id) ?? []).map((name) => [id, name])));
      });
    });

    describe('ContestEntrySlotStandingRepository.findByContest', () => {
      it('answers the contest\'s slot standings slot by slot in id order, each best first', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const [a, b] = [await enter(w, contest, squad), await enter(w, contest, squad)];
        const slots = [...entrySlotIdsOf(contest)].sort(byText);
        const rows = slots.flatMap((slotId) => [slotStanding(contest.id, a, 2, slotId), slotStanding(contest.id, b, 1, slotId)]);
        await w.slotStandings.upsertMany(contest.id, slots, [...rows].reverse(), []);
        expect((await w.slotStandings.findByContest(contest.id)).map((row) => [row.contestSeasonSlotId, row.contestEntryId]))
          .toEqual(slots.flatMap((slotId) => [[slotId, b], [slotId, a]]));
      });
    });

    it('ContestEntrySlotStandingRepository.findOfContestInSlots answers the named slots\' standings best first, none of a slot not named, and nothing for a slot not settled or for no slot', async () => {
      const w = world();
      const league = await w.league();
      const { contest } = await w.contest(league);
      const squad = await w.squad(league);
      const [a, b] = [await enter(w, contest, squad), await enter(w, contest, squad)];
      const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
      await w.slotStandings.upsertMany(contest.id, [first, second], [slotStanding(contest.id, a, 2, first), slotStanding(contest.id, b, 1, first), slotStanding(contest.id, a, 1, second)], []);
      const { contest: unsettled } = await w.contest(league);

      const rows = await w.slotStandings.findOfContestInSlots(contest.id, [first]);

      expect(rows.map((row) => [row.contestEntryId, row.contestSeasonSlotId, row.position])).toEqual([[b, first, 1], [a, first, 2]]);
      expect((await w.slotStandings.findOfContestInSlots(contest.id, [first, second])).map((row) => row.contestEntryId).sort(byText)).toEqual([a, a, b].sort(byText));
      expect(await w.slotStandings.findOfContestInSlots(unsettled.id, entrySlotIdsOf(unsettled).map((id) => expectDefined(id)))).toEqual([]);
      expect(await w.slotStandings.findOfContestInSlots(contest.id, [])).toEqual([]);
    });

    describe('ContestEntrySlotStandingRepository.sumByEntryOfContest', () => {
      it('answers each entry\'s named slots totalled in entry id order: scores and pick counts summed, the latest as-of time, and not a slot left unnamed or another contest\'s rows', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const [a, b] = [await enter(w, contest, squad), await enter(w, contest, squad)];
        const otherEntry = await enter(w, other, squad);
        const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        const otherSlot = expectDefined(entrySlotIdsOf(other)[0]);
        const [early, late] = [new Date('2031-05-01T12:00:00.000Z'), new Date('2031-05-08T12:00:00.000Z')];
        const scored = (slotId: string, entryId: string, facts: { totalScore: number | null; scoredPickCount: number; correctPickCount: number | null; asOf: Date | null }, contestId = contest.id) =>
          ({ ...slotStanding(contestId, entryId, 1, slotId), ...facts });
        await w.slotStandings.upsertMany(contest.id, [first, second], [
          scored(first, a, { totalScore: 7, scoredPickCount: 10, correctPickCount: 7, asOf: late }),
          scored(second, a, { totalScore: 5, scoredPickCount: 9, correctPickCount: 5, asOf: early }),
          scored(first, b, { totalScore: 3, scoredPickCount: 4, correctPickCount: null, asOf: null }),
        ], []);
        await w.slotStandings.upsertMany(other.id, [otherSlot], [scored(otherSlot, otherEntry, { totalScore: 99, scoredPickCount: 1, correctPickCount: 1, asOf: late }, other.id)], []);

        expect((await w.slotStandings.sumByEntryOfContest(contest.id, [second])).map((total) => [total.contestEntryId, total.totalScore])).toEqual([[a, 5]]);
        expect(await w.slotStandings.sumByEntryOfContest(contest.id, [first, second, otherSlot])).toEqual([
          { contestEntryId: a, totalScore: 12, scoredPickCount: 19, correctPickCount: 12, asOf: late },
          { contestEntryId: b, totalScore: 3, scoredPickCount: 4, correctPickCount: null, asOf: null },
        ].sort((left, right) => byText(left.contestEntryId, right.contestEntryId)));
      });

      it('answers null for an entry no settled slot scored, counts none of its picks correct where no slot counts any, and nothing for a contest with no settled slot or when no slot is named', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: unsettled } = await w.contest(league);
        const squad = await w.squad(league);
        const entry = await enter(w, contest, squad);
        const slots = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        await w.slotStandings.upsertMany(contest.id, slots, slots.map((slotId) => slotStanding(contest.id, entry, null, slotId)), []);

        expect(await w.slotStandings.sumByEntryOfContest(contest.id, [])).toEqual([]);
        expect(await w.slotStandings.sumByEntryOfContest(contest.id, slots)).toEqual([{ contestEntryId: entry, totalScore: null, scoredPickCount: 0, correctPickCount: null, asOf: null }]);
        expect(await w.slotStandings.sumByEntryOfContest(unsettled.id, entrySlotIdsOf(unsettled).map((id) => expectDefined(id)))).toEqual([]);
      });
    });

    describe('ContestEntrySlotStandingRepository.upsertMany', () => {
      it('[leaves-others] rewrites only the slots it is given, dropping an entry left out of one, and leaves the contest\'s other slot and another contest\'s standings as they were', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const [a, b] = [await enter(w, contest, squad), await enter(w, contest, squad)];
        const otherEntry = await enter(w, other, squad);
        const [rewritten, kept] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        const otherSlot = expectDefined(entrySlotIdsOf(other)[0]);
        const at = (slotId: string, entryId: string, position: number, contestId = contest.id) => slotStanding(contestId, entryId, position, slotId);
        await w.slotStandings.upsertMany(contest.id, [rewritten, kept], [at(rewritten, a, 1), at(rewritten, b, 2), at(kept, a, 2), at(kept, b, 1)], []);
        await w.slotStandings.upsertMany(other.id, [otherSlot], [at(otherSlot, otherEntry, 1, other.id)], []);

        await w.slotStandings.upsertMany(contest.id, [rewritten], [at(rewritten, b, 1)], []);

        const line = (slotId: string, entryId: string, position: number | null) => `${slotId} ${entryId} ${position}`;
        expect((await w.slotStandings.findByContests([contest.id, other.id])).map((row) => line(row.contestSeasonSlotId, row.contestEntryId, row.position)).sort(byText))
          .toEqual([line(rewritten, b, 1), line(kept, b, 1), line(kept, a, 2), line(otherSlot, otherEntry, 1)].sort(byText));
      });
    });

    describe('ContestEntrySlotStandingRepository.findByContests', () => {
      it('answers the named contests\' slot standings contest by contest in id order, not another contest\'s', async () => {
        const w = world();
        const league = await w.league();
        const contests = [(await w.contest(league)).contest, (await w.contest(league)).contest, (await w.contest(league)).contest];
        const squad = await w.squad(league);
        for (const contest of contests) {
          const entry = await enter(w, contest, squad);
          await w.slotStandings.upsertMany(contest.id, [expectDefined(entrySlotIdsOf(contest)[0])], [slotStanding(contest.id, entry, 1, expectDefined(entrySlotIdsOf(contest)[0]))], []);
        }
        const [one, two] = contests;
        expect((await w.slotStandings.findByContests([expectDefined(one).id, expectDefined(two).id])).map((row) => row.contestId))
          .toEqual([expectDefined(one).id, expectDefined(two).id].sort(byText));
      });
    });

    describe('ContestEntrySlotStandingRepository.findSlotsSettled', () => {
      it('answers which of the named contest slots have standings, matching each slot with its own contest', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const { contest: other } = await w.contest(league);
        const squad = await w.squad(league);
        const [settled, open] = entrySlotIdsOf(contest);
        const [otherSettled] = entrySlotIdsOf(other);
        await w.slotStandings.upsertMany(contest.id, [expectDefined(settled)], [slotStanding(contest.id, await enter(w, contest, squad), 1, expectDefined(settled))], []);
        await w.slotStandings.upsertMany(other.id, [expectDefined(otherSettled)], [slotStanding(other.id, await enter(w, other, squad), 1, expectDefined(otherSettled))], []);
        const answered = await w.slotStandings.findSlotsSettled([{ contestId: contest.id, contestSeasonSlotId: expectDefined(settled) }, { contestId: contest.id, contestSeasonSlotId: expectDefined(open) }]);
        expect([...answered]).toEqual([settled]);
      });
    });

    describe('ContestEntrySlotStandingRepository.findSlotRevisions', () => {
      it('answers each covered slot of the contest with the revision its results must be settled at and the one the contest last took it in at, null until it has, and no other contest\'s slot', async () => {
        const w = world();
        const league = await w.league();
        const [{ contest }, { contest: other }] = [await w.contest(league), await w.contest(league)];
        const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        const otherFirst = expectDefined(entrySlotIdsOf(other)[0]);
        await w.slotStandings.saveSettledRevisions(contest.id, [{ contestSeasonSlotId: second, resultsRevision: 0 }]);
        await w.slotStandings.saveSettledRevisions(other.id, [{ contestSeasonSlotId: otherFirst, resultsRevision: 3 }]);

        const read = await w.slotStandings.findSlotRevisions(contest.id);

        expect(new Map(read.map((slot) => [slot.contestSeasonSlotId, [slot.resultsRevision, slot.settledResultsRevision, slot.statusSetByHand]])))
          .toEqual(new Map([[first, [0, null, false]], [second, [0, 0, false]]]));
        expect(read.every((slot) => typeof slot.seasonSlotId === 'string' && slot.seasonSlotId.length > 0)).toBe(true);
        expect((await w.slotStandings.findSlotRevisions(other.id)).filter((slot) => slot.contestSeasonSlotId === otherFirst).map((slot) => slot.settledResultsRevision)).toEqual([3]);
      });
    });

    describe('ContestEntrySlotStandingRepository.findSettledGameSlots', () => {
      it('answers each named contest\'s slots that settled with a count of games, by slot id, with the tiebreaker value saved, and no open slot, roster slot or other contest\'s', async () => {
        const w = world();
        const league = await w.league();
        const [{ contest }, { contest: roster }, { contest: other }] = [await w.contest(league), await w.contest(league), await w.contest(league)];
        const [first, second] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
        const save = (of: ContestWithDraw, contestSeasonSlotId: string, tiebreakerActual: number | null, countedGameCount: number | null) => w.slotStandings.saveSettledSlots(of.id, [{ contestSeasonSlotId, tiebreakerActual, countedGameCount }]);
        await save(contest, second, null, 12);
        await save(roster, expectDefined(entrySlotIdsOf(roster)[0]), 280, null);
        await save(other, expectDefined(entrySlotIdsOf(other)[0]), 51, 16);

        expect(await w.slotStandings.findSettledGameSlots([contest.id, roster.id])).toEqual([{ contestId: contest.id, contestSeasonSlotId: second, tiebreakerActual: null, countedGameCount: 12 }]);
        await save(contest, first, 41, 14);
        expect((await w.slotStandings.findSettledGameSlots([contest.id])).map((slot) => [slot.contestSeasonSlotId, slot.tiebreakerActual, slot.countedGameCount]))
          .toEqual([[first, 41, 14], [second, null, 12]].sort((left, right) => byText(String(left[0]), String(right[0]))));
        expect(await w.slotStandings.findSettledGameSlots([])).toEqual([]);
      });
    });

    describe('ContestEntrySlotStandingRepository.findSettledSurvivorWeeks', () => {
      it('answers each named entry\'s saved survivor weeks, by entry then slot, and none for a week the entry has no saved row in, or for another entry', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const [alive, out, unasked] = [await enter(w, contest, squad), await enter(w, contest, squad), await enter(w, contest, squad)];
        const slots = [...entrySlotIdsOf(contest)].sort(byText);
        const [first, second] = slots.map((id) => expectDefined(id));
        const survived = { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0 };
        const missed = { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK, livesLost: 1 };
        const row = (entryId: string, slotId: string, survivor: ContestEntrySlotStandingWrite['survivor']) => ({ ...slotStanding(contest.id, entryId, 1, slotId), survivor });
        await w.slotStandings.upsertMany(contest.id, slots, [row(alive, second, survived), row(alive, first, survived), row(out, first, missed), row(unasked, first, survived)], []);

        const weeks = new Map([[alive, [{ slot: first, saved: survived }, { slot: second, saved: survived }]], [out, [{ slot: first, saved: missed }]]]);
        expect(await w.slotStandings.findSettledSurvivorWeeks([out, alive, alive]))
          .toEqual([alive, out].sort(byText).flatMap((contestEntryId) => (weeks.get(contestEntryId) ?? []).map(({ slot, saved }) => ({ contestEntryId, contestSeasonSlotId: slot, outcome: saved.outcome, cause: saved.cause }))));
        expect(await w.slotStandings.findSettledSurvivorWeeks([])).toEqual([]);
      });
    });

    describe('ContestEntrySlotStandingRepository.findSettledSurvivorOutcomeOfEntry', () => {
      it('answers how the asked week went for the entry, not another week or another entry in it, and none for a week it has no saved row in', async () => {
        const w = world();
        const league = await w.league();
        const { contest } = await w.contest(league);
        const squad = await w.squad(league);
        const [out, other] = [await enter(w, contest, squad), await enter(w, contest, squad)];
        const slots = entrySlotIdsOf(contest);
        const [first, second] = slots.map((id) => expectDefined(id));
        const row = (entryId: string, slotId: string, outcome: SettledSurvivorWeekOutcome, livesLost: number) => ({ ...slotStanding(contest.id, entryId, 1, slotId), survivor: { outcome, cause: SurvivorWeekCause.PICK, livesLost } });
        await w.slotStandings.upsertMany(contest.id, slots, [
          row(other, first, SurvivorWeekOutcome.SURVIVED, 0), row(out, first, SurvivorWeekOutcome.ELIMINATED, 1), row(other, second, SurvivorWeekOutcome.SURVIVED, 0),
        ], []);

        expect(await w.slotStandings.findSettledSurvivorOutcomeOfEntry(out, first)).toBe(SurvivorWeekOutcome.ELIMINATED);
        expect(await w.slotStandings.findSettledSurvivorOutcomeOfEntry(other, first)).toBe(SurvivorWeekOutcome.SURVIVED);
        expect(await w.slotStandings.findSettledSurvivorOutcomeOfEntry(out, second)).toBeNull();
      });
    });

    /** An entry's four picks from the pool, three settled in one slot (counted, dropped and not scored) and one in another, beside another entry's, read back for the entry by slot. */
    async function expectSettledPicksOfEntry(pool: RosterPickPool): Promise<void> {
      const w = world();
      const league = await w.league();
      const { contest, eventIds: [event] } = await w.contest(league);
      const squad = await w.squad(league);
      const [entry, other] = [await enter(w, contest, squad), await enter(w, contest, squad)];
      const [slot, otherSlot] = entrySlotIdsOf(contest).map((id) => expectDefined(id));
      const newPick = (of = entry) => (pool === RosterPickPool.EVENT_FIELD ? w.pick(of, event) : w.seasonPick(of, event));
      const [counted, dropped, unscored, elsewhere] = [await newPick(), await newPick(), await newPick(), await newPick()];
      const row = (slotId: string, picks: NonNullable<ContestEntrySlotStandingWrite['rosterPicks']>['picks'], of = entry) => ({ ...slotStanding(contest.id, of, 1, slotId), rosterPicks: { pool, picks } });
      const saved = [
        { pickId: counted, result: RosterPickResult.COUNTED, scoredValue: -7 },
        { pickId: dropped, result: RosterPickResult.DROPPED, scoredValue: 3 },
        { pickId: unscored, result: RosterPickResult.NOT_SCORED, scoredValue: null },
      ];
      await w.slotStandings.upsertMany(contest.id, [slot, otherSlot], [row(slot, saved), row(otherSlot, [{ pickId: elsewhere, result: RosterPickResult.COUNTED, scoredValue: 1 }]), row(slot, [{ pickId: await newPick(other), result: RosterPickResult.COUNTED, scoredValue: 2 }], other)], []);
      const read = (of: RosterPickPool) => (of === RosterPickPool.EVENT_FIELD ? w.slotStandings.findSettledPicksOfEntry(entry, slot) : w.slotStandings.findSettledSeasonTeamPicksOfEntry(entry, slot));

      expect(await read(pool)).toEqual([...saved].sort((left, right) => byText(left.pickId, right.pickId)).map((pick) => ({ contestSeasonSlotId: slot, ...pick })));
      expect(await read(pool === RosterPickPool.EVENT_FIELD ? RosterPickPool.SEASON_TEAMS : RosterPickPool.EVENT_FIELD)).toEqual([]);
    }

    it('ContestEntrySlotStandingRepository.findSettledPicksOfEntry answers how each of the entry\'s event-field picks settled in the slot, by pick id, and nothing of another slot, another entry or a Season-team pick', async () => {
      await expectSettledPicksOfEntry(RosterPickPool.EVENT_FIELD);
    });

    it('ContestEntrySlotStandingRepository.findSettledSeasonTeamPicksOfEntry answers how each of the entry\'s Season-team picks settled in the slot, by pick id, and nothing of another slot, another entry or an event-field pick', async () => {
      await expectSettledPicksOfEntry(RosterPickPool.SEASON_TEAMS);
    });

    describe('LeagueMembershipRepository.findByLeagueAndUser', () => {
      it('answers the user\'s membership of that league whatever its status, and null in another league', async () => {
        const w = world();
        const league = await w.league();
        const user = await w.user();
        const removed = await w.member(league, user, { status: LeagueMembershipStatus.INACTIVE });
        expect((await w.memberships.findByLeagueAndUser(league, user))?.id).toBe(removed);
        expect(await w.memberships.findByLeagueAndUser(await w.league(), user)).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findBySquad', () => {
      it('answers the one squad\'s active seats by join date, not a left seat or another squad\'s', async () => {
        const w = world();
        const league = await w.league();
        const squad = await w.squad(league);
        const later = await w.seat(squad, league, await w.user(), { joinedAt: day(2) });
        const first = await w.seat(squad, league, await w.user(), { joinedAt: day(1) });
        await w.seat(squad, league, await w.user(), { status: SquadMembershipStatus.INACTIVE });
        await w.seat(await w.squad(league), league, await w.user());
        expect(ids(await w.squadMemberships.findBySquad(squad))).toEqual([first, later]);
      });
    });

    describe('SquadRepository.findNameWithOwners', () => {
      it('answers the one squad\'s name with its active seats by join date, not a left seat or another squad\'s, and null for no squad', async () => {
        const w = world();
        const league = await w.league();
        const squad = await w.squad(league);
        const later = await w.seat(squad, league, await w.user(), { joinedAt: day(2) });
        const first = await w.seat(squad, league, await w.user(), { joinedAt: day(1) });
        await w.seat(squad, league, await w.user(), { status: SquadMembershipStatus.INACTIVE });
        await w.seat(await w.squad(league), league, await w.user());
        const read = await w.squads.findNameWithOwners(squad);
        expect(read?.name).toBe((await w.squads.findNames([squad])).get(squad));
        expect(ids(read?.owners ?? [])).toEqual([first, later]);
        expect(await w.squads.findNameWithOwners(randomUUID())).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findBySquads', () => {
      it('answers the squads\' active seats by join date, not a left seat or another squad\'s', async () => {
        const w = world();
        const league = await w.league();
        const [one, two] = [await w.squad(league), await w.squad(league)];
        const later = await w.seat(one, league, await w.user(), { joinedAt: day(2) });
        const first = await w.seat(two, league, await w.user(), { joinedAt: day(1) });
        await w.seat(one, league, await w.user(), { status: SquadMembershipStatus.INACTIVE });
        await w.seat(await w.squad(league), league, await w.user());
        expect(ids(await w.squadMemberships.findBySquads([one, two]))).toEqual([first, later]);
      });
    });

    describe('SquadMembershipRepository.findBySquadAndUser', () => {
      it('answers the user\'s seat on that squad, a left one with its status, and null for another member\'s squad or another user', async () => {
        const w = world();
        const league = await w.league();
        const [squad, other] = [await w.squad(league), await w.squad(league)];
        const [user, gone, stranger] = [await w.user(), await w.user(), await w.user()];
        const seat = await w.seat(squad, league, user);
        const left = await w.seat(squad, league, gone, { status: SquadMembershipStatus.INACTIVE });
        await w.seat(other, league, stranger);
        expect(await w.squadMemberships.findBySquadAndUser(squad, user)).toMatchObject({ id: seat, status: SquadMembershipStatus.ACTIVE });
        expect(await w.squadMemberships.findBySquadAndUser(squad, gone)).toMatchObject({ id: left, status: SquadMembershipStatus.INACTIVE });
        expect(await w.squadMemberships.findBySquadAndUser(other, user)).toBeNull();
        expect(await w.squadMemberships.findBySquadAndUser(squad, stranger)).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findByLeagueAndUser', () => {
      it('answers the user\'s seat in that league, and null in another league', async () => {
        const w = world();
        const league = await w.league();
        const user = await w.user();
        const seat = await w.seat(await w.squad(league), league, user);
        expect((await w.squadMemberships.findByLeagueAndUser(league, user))?.id).toBe(seat);
        expect(await w.squadMemberships.findByLeagueAndUser(await w.league(), user)).toBeNull();
      });
    });

    describe('SquadRepository.findNames', () => {
      it('answers the asked squads\' names by id, inactive ones too, leaving out an id with no squad', async () => {
        const w = world();
        const league = await w.league();
        const birdies = await w.squad(league, 'Birdies');
        const left = await w.squad(league, 'Left', SquadStatus.INACTIVE);
        await w.squad(league, 'Not asked');
        expect(await w.squads.findNames([birdies, left, birdies, randomUUID()])).toEqual(new Map([[birdies, 'Birdies'], [left, 'Left']]));
        expect(await w.squads.findNames([])).toEqual(new Map());
      });
    });

    describe('SquadRepository.countActiveByLeague', () => {
      it('counts the league\'s active squads, not an inactive one or another league\'s', async () => {
        const w = world();
        const league = await w.league();
        await w.squad(league);
        await w.squad(league);
        await w.squad(league, 'Left', SquadStatus.INACTIVE);
        await w.squad(await w.league());
        expect(await w.squads.countActiveByLeague(league)).toBe(2);
        expect(await w.squads.countActiveByLeague(await w.league())).toBe(0);
      });
    });

    describe('LeagueRepository.findPage', () => {
      it('[first-page] answers the leagues, active or not, in id order up to the limit', async () => {
        const w = world();
        const [low, closed, high] = [await w.league(), await w.league({ isActive: false }), await w.league()].sort();
        expect(among(ids(await w.leagues.findPage(null, 100_000)), [low, closed, high])).toEqual([low, closed, high]);
        expect(await w.leagues.findPage(null, 1)).toHaveLength(1);
      });

      it('[after-league] answers only the leagues after the one named, so the next page starts past the last', async () => {
        const w = world();
        const [low, high] = [await w.league(), await w.league()].sort();
        expect(among(ids(await w.leagues.findPage(low, 100_000)), [low, high])).toEqual([high]);
      });
    });

    describe('UserRepository.findByIds', () => {
      it('answers the users named, leaving out an id with no user', async () => {
        const w = world();
        const [ann, bob] = [await w.user(), await w.user()];
        await w.user();
        expect(ids(await w.users.findByIds([ann, bob, randomUUID()])).sort(byText)).toEqual([ann, bob].sort(byText));
      });
    });

    describe('UserRepository.findActiveByLeague, UserRepository.findActiveCommissioners, UserRepository.findActiveCommissionersAnd and UserRepository.findActiveMembersAmong', () => {
      it('answer every member, the commissioners, the commissioners with the named members, and the named members alone, by name, leaving out a member not named, a removed one and a person of another league', async () => {
        const w = world();
        const home = await w.league();
        const boss = await w.user({ firstName: 'Bo', lastName: 'Boss' });
        const named = await w.user({ firstName: 'Al', lastName: 'Able' });
        const [unnamed, removed, elsewhere] = [await w.user({ firstName: 'Cy', lastName: 'Cole' }), await w.user(), await w.user()];
        await w.member(home, boss, { role: LeagueRole.COMMISSIONER });
        await w.member(home, named);
        await w.member(home, unnamed);
        await w.member(home, removed, { status: LeagueMembershipStatus.INACTIVE });
        await w.member(await w.league(), elsewhere, { role: LeagueRole.COMMISSIONER });
        expect(ids(await w.users.findActiveByLeague(home))).toEqual([named, boss, unnamed]);
        expect(ids(await w.users.findActiveCommissioners(home))).toEqual([boss]);
        expect(ids(await w.users.findActiveCommissionersAnd(home, [named, removed, elsewhere]))).toEqual([named, boss]);
        expect(ids(await w.users.findActiveMembersAmong(home, [named, removed, elsewhere]))).toEqual([named]);
      });
    });
  },
);

// The entry slot owner's tiebreaker writer, against Postgres only (#3223): the repository's
// update calls it for a roster contest's one row.
describe('the entry slot tiebreaker writer', () => {
  it('[leaves-others] writeEntryTiebreaker writes the tiebreaker on every row of its own entry, leaving their status and another entry\'s rows', async () => {
    const w = await postgresWorld();
    const league = await w.league();
    const { contest } = await w.contest(league);
    const squad = await w.squad(league);
    const mine = await enter(w, contest, squad);
    const other = await enter(w, contest, squad);

    await asWriteRoute(() => writeEntryTiebreaker(asOwnerTransaction<'contests'>(getAppPrisma()), mine, 42));

    const rows = await getPrisma().contestEntrySlot.findMany({ where: { contestEntryId: { in: [mine, other] } }, select: { contestEntryId: true, status: true, tiebreakerValue: true } });
    expect(rows.filter((row) => row.contestEntryId === mine).map((row) => [row.status, row.tiebreakerValue])).toEqual(entrySlotIdsOf(contest).map(() => [ContestEntryStatus.DRAFT, 42]));
    expect(rows.filter((row) => row.contestEntryId === other).map((row) => [row.status, row.tiebreakerValue])).toEqual(entrySlotIdsOf(contest).map(() => [ContestEntryStatus.DRAFT, null]));
  });
});

describe('ContestEntryRepository entrant reads, however many entries a contest has', () => {
  const submittedEntries = async (rows: number) => {
    const w = await postgresWorld();
    const league = await w.league();
    const { contest } = await w.contest(league);
    const squad = await w.squad(league);
    const slotId = expectDefined(entrySlotIdsOf(contest)[0]);
    for (let entry = 0; entry < rows; entry += 1) {
      const made = await w.entries.create({ contestId: contest.id, squadId: squad, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: [slotId], tiebreakerValue: 41 }, NO_LIMITS);
      if (made.status !== 'created') throw new Error(`seed: entry refused (${made.status})`);
      await w.submit(made.entry.id, slotId);
    }
    return { w, contestId: contest.id, slotId };
  };

  it('ContestEntryRepository.findEntrants, findEntrantsOfSlot and findWithTiebreakerGuessOnSlot send the same statements for 2 entries as for 20', async () => {
    await expectSameStatementCount({
      seed: submittedEntries,
      call: async ({ w, contestId, slotId }) => [
        ...await w.entries.findEntrants(contestId),
        ...await w.entries.findEntrantsOfSlot(slotId),
        ...await w.entries.findWithTiebreakerGuessOnSlot(slotId),
      ],
      rowsShown: (found) => found.length,
    });
  });

  it('EntriesWithSquads.findSummariesListedTo and findSummariesOfAll send the same statements for 2 entries as for 20, with and without a viewer\'s team', async () => {
    await expectSameStatementCount({
      seed: submittedEntries,
      call: async ({ w, contestId }) => [
        ...await w.entriesWithSquads.findSummariesListedTo(contestId, null),
        ...await w.entriesWithSquads.findSummariesListedTo(contestId, randomUUID()),
        ...await w.entriesWithSquads.findSummariesOfAll(contestId),
      ],
      rowsShown: (found) => found.length,
    });
  });
});

// One entry's saved standings (#4096), against Postgres only: the in-memory world plays no opened row.
describe('one entry\'s settled standings', () => {
  async function twoEntries() {
    const w = await postgresWorld();
    const league = await w.league();
    const { contest, eventIds: [event] } = await w.contest(league);
    const squad = await w.squad(league);
    const [mine, other, unsettled] = [await enter(w, contest, squad), await enter(w, contest, squad), await enter(w, contest, squad)];
    const slots = entrySlotIdsOf(contest);
    const [first, second] = slots.map((id) => expectDefined(id));
    return { w, contest, event, mine, other, unsettled, slots, first, second };
  }

  it('ContestEntryStandingRepository.findOfEntry answers the entry\'s saved place in its contest, not another entry\'s, and none before the contest settles it', async () => {
    const { w, contest, mine, other, unsettled } = await twoEntries();
    await w.standings.upsertMany(contest.id, [{ ...standing(contest.id, other, 1), totalScore: 9 }, { ...standing(contest.id, mine, 2), totalScore: 7 }]);

    expect(await w.standings.findOfEntry(mine)).toMatchObject({ contestEntryId: mine, position: 2, displayPosition: '2', totalScore: 7 });
    expect(await w.standings.findOfEntry(unsettled)).toBeNull();
  });

  it('ContestEntryStandingRepository.findPlacesOfEntries answers the asked entries\' places best first, not another entry\'s, not one settlement left unplaced, and none before the contest settles or for no entry', async () => {
    const { w, contest, mine, other, unsettled } = await twoEntries();
    expect(await w.standings.findPlacesOfEntries([mine, other])).toEqual([]);
    await w.standings.upsertMany(contest.id, [standing(contest.id, other, 1), standing(contest.id, mine, 7), { ...standing(contest.id, unsettled, 9), position: null, displayPosition: null }]);

    expect(await w.standings.findPlacesOfEntries([mine, other, unsettled])).toEqual([1, 7]);
    expect(await w.standings.findPlacesOfEntries([mine])).toEqual([7]);
    expect(await w.standings.findPlacesOfEntries([])).toEqual([]);
  });

  it('ContestEntryStandingRepository.findSettledSurvivorSeasonOfEntry answers the entry\'s weeks survived and the week that put it out, not another entry\'s, and none for an entry with no survivor season', async () => {
    const { w, contest, mine, other, unsettled, first } = await twoEntries();
    await w.standings.upsertMany(contest.id, [
      { ...standing(contest.id, other, 1), survivor: { weeksSurvived: 2, outContestSeasonSlotId: null } },
      { ...standing(contest.id, mine, 2), survivor: { weeksSurvived: 0, outContestSeasonSlotId: first } },
      standing(contest.id, unsettled, 3),
    ]);

    expect(await w.standings.findSettledSurvivorSeasonOfEntry(mine)).toEqual({ weeksSurvived: 0, outContestSeasonSlotId: first });
    expect(await w.standings.findSettledSurvivorSeasonOfEntry(other)).toEqual({ weeksSurvived: 2, outContestSeasonSlotId: null });
    expect(await w.standings.findSettledSurvivorSeasonOfEntry(unsettled)).toBeNull();
  });

  it('ContestEntryStandingRepository.findSettledSurvivorStandings answers each entry\'s place and season in the asked contest by entry, not an entry with no survivor season, and none before the contest settles', async () => {
    const { w, contest, mine, other, unsettled, first } = await twoEntries();
    await w.standings.upsertMany(contest.id, [
      { ...standing(contest.id, other, 1), survivor: { weeksSurvived: 2, outContestSeasonSlotId: null } },
      { ...standing(contest.id, mine, 2), survivor: { weeksSurvived: 0, outContestSeasonSlotId: first } },
      standing(contest.id, unsettled, 3),
    ]);
    const { contest: notSettled } = await twoEntries();

    expect(await w.standings.findSettledSurvivorStandings(contest.id)).toEqual([
      { contestEntryId: other, position: 1, displayPosition: '1', weeksSurvived: 2, outContestSeasonSlotId: null },
      { contestEntryId: mine, position: 2, displayPosition: '2', weeksSurvived: 0, outContestSeasonSlotId: first },
    ].sort((left, right) => byText(left.contestEntryId, right.contestEntryId)));
    expect(await w.standings.findSettledSurvivorStandings(notSettled.id)).toEqual([]);
  });

  it('ContestEntrySlotStandingRepository.findOfEntryInSlot answers the entry\'s saved place in the asked slot, not its other slot\'s or another entry\'s, and none in a slot it has no saved row in', async () => {
    const { w, contest, mine, other, unsettled, slots, first, second } = await twoEntries();
    await w.slotStandings.upsertMany(contest.id, slots, [slotStanding(contest.id, other, 1, first), slotStanding(contest.id, mine, 2, first), slotStanding(contest.id, mine, 1, second)], []);

    expect(await w.slotStandings.findOfEntryInSlot(mine, first)).toMatchObject({ contestEntryId: mine, contestSeasonSlotId: first, position: 2 });
    expect(await w.slotStandings.findOfEntryInSlot(mine, second)).toMatchObject({ contestSeasonSlotId: second, position: 1 });
    expect(await w.slotStandings.findOfEntryInSlot(unsettled, first)).toBeNull();
  });
});

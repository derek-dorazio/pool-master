/**
 * The contests' contract: the contest, configuration and event reads of the in-memory contest
 * world, the same cases against their Prisma adapters (rules/testing-rules.md §2 *In-memory
 * fakes*). Each event covers one synced Season slot starting with it. Reads that span every league
 * (drafts due, reminders due, abandoned drafts, a sport's events) are asserted on this case's rows.
 */
import { expectDefined } from '../../support/expect-defined';
import { randomUUID } from 'node:crypto';
import type { ContestConfigurationRepository, ContestRepository, SportEventRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, LeagueStatus, ScoringDefinition, SeasonSlotStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { writeFixtureConfiguration } from '../../support/contest-rows';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { asWriteRouteCalls, cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners, integrationAdapters } from '../helpers';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { describeRepositoryContract } from '../repository-contract';
import { seedContest, seedEvent, seedLeague } from './postgres-rows';

interface EventSeed {
  startDate: Date;
  status?: SportEventStatus;
  championshipYear?: number;
  /** The event's one slot's status; it starts with the event. */
  slotStatus?: SeasonSlotStatus;
}

interface SeededEvent {
  id: string;
  sportLeagueSeasonId: string;
  sportLeagueId: string;
}

interface ContestsWorld {
  contests: ContestRepository;
  configurations: ContestConfigurationRepository;
  events: SportEventRepository;
  league(): Promise<string>;
  event(seed: EventSeed): Promise<SeededEvent>;
  contest(leagueId: string, sportEventIds: readonly string[], options?: { status?: ContestStatus; contestType?: ContestType }): Promise<string>;
  configure(contestId: string): Promise<string>;
  remindAt(contestId: string, at: Date | null): Promise<void>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NOW = new Date('2031-05-01T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
/** A pause long enough that the next contest's createdAt is later on both targets. */
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

async function postgresWorld(): Promise<ContestsWorld> {
  const prisma = getPrisma();
  const app = getAppPrisma();
  return {
    contests: asWriteRouteCalls(integrationAdapters().contests),
    configurations: asWriteRouteCalls(integrationAdapters().contestConfigurations),
    events: asWriteRouteCalls(integrationOwners(app).events.sportEvents),
    league: async () => (await seedLeague()).leagueId,
    event: async ({ startDate, status, championshipYear, slotStatus }) => {
      const id = await seedEvent({ startDate, status, championshipYear });
      const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id }, select: { sportLeagueSeasonId: true, sportLeagueSeason: { select: { sportLeagueId: true } } } });
      const { sportLeagueSeasonCompetitionSlotId: slotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      // The case's slot status, as a root admin sets it.
      if (slotStatus !== undefined) await setSlotStatusByHand(prisma, [slotId], slotStatus, (await createTestUser({ isRootAdmin: true })).user.id);
      return { id, sportLeagueSeasonId: event.sportLeagueSeasonId, sportLeagueId: event.sportLeagueSeason.sportLeagueId };
    },
    contest: async (leagueId, sportEventIds, options = {}) => {
      await tick();
      return seedContest(leagueId, sportEventIds, options);
    },
    configure: async (contestId) => {
      const template = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED }, orderBy: { id: 'asc' }, select: { id: true } });
      return (await writeFixtureConfiguration(prisma, {
        contestId,
        templateId: template.id,
        rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
        maxEntriesPerSquad: null,
        scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
      })).id;
    },
    remindAt: async (contestId, when) => {
      await prisma.contest.update({ where: { id: contestId }, data: { nextReminderAt: when } });
    },
  };
}

function inMemoryWorld(): ContestsWorld {
  const world = new InMemoryContestWorld();
  let made = 0;
  return {
    contests: world.contestRepo(),
    configurations: world.configurationRepo(),
    events: world.sportEventRepo(),
    league: async () => world.addLeague().id,
    event: async ({ startDate, status = SportEventStatus.SCHEDULED, championshipYear = 2031, slotStatus = SeasonSlotStatus.SCHEDULED }) => {
      const sportLeagueSeasonId = `season-${String(championshipYear)}`;
      // One slot of its own, as the Postgres event has, rather than one per golf round.
      const event = world.addSportEvent({ name: `Contract Event ${randomUUID().slice(0, 6)}`, startDate, status, sport: Sport.GOLF, sportLeagueId: 'fixture-tour', sportLeagueSeasonId, slotDefinitions: [] });
      world.addSeasonSlot(event.id, { startsAt: startDate, status: slotStatus });
      return { id: event.id, sportLeagueSeasonId, sportLeagueId: 'fixture-tour' };
    },
    contest: async (leagueId, sportEventIds, { status = ContestStatus.OPEN, contestType = ContestType.TIERED } = {}) => {
      made += 1;
      // Made in order, as the database stamps each row's createdAt.
      return world.addContest(leagueId, { sportEventIds: [...sportEventIds], status, contestType, createdAt: new Date(Date.now() - 60_000 + made) }).id;
    },
    configure: async (contestId) => world.addConfiguration(contestId).id,
    remindAt: async (contestId, when) => {
      world.reminderChecks.set(contestId, when);
    },
  };
}

const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);
const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** What each depth of a contest read answers, so a depth that joins more than it names fails here (#3986). */
const ROW_KEYS = ['championshipYear', 'contestType', 'createdAt', 'endsAt', 'id', 'leagueId', 'name', 'openedAt', 'sportLeagueSeasonId', 'status', 'typeDefinition', 'updatedAt'];
const COVERAGE_KEYS = [...ROW_KEYS, 'coveredSeasonSlotIds', 'coveredSlotDefinitionIds', 'coveredSlots', 'sportEventIds'].sort();
const DRAW_KEYS = [...COVERAGE_KEYS, 'drawnAt', 'leagueStatus', 'squaresGame'].sort();
/** The rows among `mine`, in the order answered. */
const among = (answered: readonly string[], mine: readonly string[]) => answered.filter((id) => mine.includes(id));

describeRepositoryContract<ContestsWorld>(
  'Contests',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('ContestRepository.findOpenWindowsByLeague', () => {
      it('answers the league\'s open contests newest first, each with its name, its events and its slots\' locks and nothing more, not a draft\'s, a live one\'s or another league\'s', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const older = await w.contest(league, [event.id]);
        const newer = await w.contest(league, [event.id]);
        await w.contest(league, [event.id], { status: ContestStatus.DRAFT });
        await w.contest(league, [event.id], { status: ContestStatus.ACTIVE });
        await w.contest(await w.league(), [event.id]);
        const covered = expectDefined((await w.contests.findWithDrawById(older))?.coveredSlots.at(0));

        const answered = await w.contests.findOpenWindowsByLeague(league);

        expect(ids(answered)).toEqual([newer, older]);
        const window = expectDefined(answered[1]);
        expect(Object.keys(window).sort()).toEqual(['contestType', 'coveredSlots', 'drawnAt', 'id', 'leagueStatus', 'name', 'sportEventIds', 'squaresGame', 'status']);
        expect(window).toEqual(expect.objectContaining({ status: ContestStatus.OPEN, leagueStatus: LeagueStatus.ACTIVE, drawnAt: undefined, squaresGame: undefined, sportEventIds: [event.id] }));
        expect(window.coveredSlots).toEqual([{ seasonSlotId: covered.seasonSlotId, sportEventId: event.id, status: SeasonSlotStatus.SCHEDULED, locksAt: covered.locksAt }]);
      });
    });

    describe('ContestRepository.findLeaderboardInputVersions', () => {
      it('answers each named contest with its entry count and the events its slots are played in, once each, and leaves out a contest not named or gone', async () => {
        const w = world();
        const league = await w.league();
        const first = await w.event({ startDate: at(48) });
        const second = await w.event({ startDate: at(72) });
        const named = await w.contest(league, [first.id, second.id]);
        await w.contest(league, [first.id]);

        const answered = await w.contests.findLeaderboardInputVersions([named, randomUUID()]);

        expect(answered.map(({ contestId, entryCount, latestEntryUpdatedAt, events }) => ({
          contestId,
          entryCount,
          latestEntryUpdatedAt,
          events: events.map(({ sportEventId }) => sportEventId).sort(byText),
        }))).toEqual([{ contestId: named, entryCount: 0, latestEntryUpdatedAt: null, events: [first.id, second.id].sort(byText) }]);
      });
    });

    describe('ContestRepository.findCurrentByLeague', () => {
      it('answers the league\'s unfinished contests newest first, leaving out a draft that can no longer open', async () => {
        const w = world();
        const league = await w.league();
        const ahead = await w.event({ startDate: new Date(Date.now() + 48 * HOUR) });
        const started = await w.event({ startDate: new Date(Date.now() - 48 * HOUR), status: SportEventStatus.IN_PROGRESS, slotStatus: SeasonSlotStatus.IN_PROGRESS });
        const finished = await w.event({ startDate: new Date(Date.now() - 96 * HOUR), status: SportEventStatus.COMPLETED, slotStatus: SeasonSlotStatus.COMPLETED });
        const open = await w.contest(league, [started.id]);
        const draft = await w.contest(league, [ahead.id], { status: ContestStatus.DRAFT });
        await w.contest(league, [started.id], { status: ContestStatus.DRAFT });
        await w.contest(league, [finished.id], { status: ContestStatus.DRAFT });
        await w.contest(league, [finished.id], { status: ContestStatus.COMPLETED });
        await w.contest(await w.league(), [ahead.id]);
        expect(ids(await w.contests.findCurrentByLeague(league, new Date()))).toEqual([draft, open]);
      });

      it('answers each contest with every slot it covers, as the one-contest read answers them, and nothing of a slot a list row does not read', async () => {
        const w = world();
        const league = await w.league();
        const first = await w.event({ startDate: at(48) });
        const second = await w.event({ startDate: at(96) });
        const both = await w.contest(league, [second.id, first.id]);
        const one = await w.contest(league, [second.id], { status: ContestStatus.ACTIVE });
        const wholes = await Promise.all([one, both].map(async (id) => expectDefined(await w.contests.findWithDrawById(id))));

        const listed = await w.contests.findCurrentByLeague(league, new Date());

        expect(listed.map(({ id, name, status, sportEventIds, coveredSlots }) => ({ id, name, status, sportEventIds, coveredSlots }))).toEqual(wholes.map((whole) => ({
          id: whole.id,
          name: whole.name,
          status: whole.status,
          sportEventIds: whole.sportEventIds,
          coveredSlots: whole.coveredSlots.map(({ seasonSlotId, sportEventId, status, startsAt, locksAt, slotKind, weekNumber, playOrder }) => ({ seasonSlotId, sportEventId, status, startsAt, locksAt, slotKind, weekNumber, playOrder })),
        })));
        expect(listed.map(({ coveredSlots }) => coveredSlots.length)).toEqual([1, 2]);
        expect(Object.keys(expectDefined(listed[0])).sort()).toEqual([
          'championshipYear', 'contestType', 'coverageMode', 'coveredSlots', 'drawnAt', 'id', 'leagueId', 'leagueStatus', 'name',
          'seasonName', 'sport', 'sportEventIds', 'sportLeagueName', 'sportUrlSegment', 'squaresGame', 'status', 'typeDefinition',
        ]);
      });
    });

    describe('ContestRepository.hasAnyInLeague', () => {
      it('is true for a league whose only contest has finished, and false for one with none while another league has some', async () => {
        const w = world();
        const [withFinished, withNone] = [await w.league(), await w.league()];
        await w.contest(withFinished, [(await w.event({ startDate: at(48) })).id], { status: ContestStatus.COMPLETED });

        expect(await Promise.all([withFinished, withNone].map((league) => w.contests.hasAnyInLeague(league)))).toEqual([true, false]);
      });
    });

    describe('ContestRepository.findRunningShapesByLeague', () => {
      it('answers the league\'s current contests newest first as the duplicate rule reads them: id, type, preset, covered slots and Game, nothing more', async () => {
        const w = world();
        const league = await w.league();
        const ahead = await w.event({ startDate: new Date(Date.now() + 48 * HOUR) });
        const finished = await w.event({ startDate: new Date(Date.now() - 96 * HOUR), status: SportEventStatus.COMPLETED, slotStatus: SeasonSlotStatus.COMPLETED });
        const open = await w.contest(league, [ahead.id]);
        const draft = await w.contest(league, [ahead.id], { status: ContestStatus.DRAFT });
        const closed = await w.contest(league, [finished.id], { status: ContestStatus.DRAFT });
        const elsewhere = await w.contest(await w.league(), [ahead.id]);
        for (const contestId of [open, draft, closed, elsewhere]) await w.configure(contestId);

        const running = await w.contests.findRunningShapesByLeague(league, new Date());

        expect(ids(running)).toEqual([draft, open]);
        const whole = await w.contests.findWithDrawById(open);
        const shape = running.find((each) => each.id === open);
        expect(shape && Object.keys(shape).sort()).toEqual(['contestType', 'coveredSeasonSlotIds', 'id', 'squaresGame', 'templateId']);
        expect(shape?.coveredSeasonSlotIds).toEqual(whole?.coveredSeasonSlotIds);
        expect(shape?.templateId.length).toBeGreaterThan(0);
      });
    });

    describe('ContestRepository.findRowById', () => {
      it('answers the contest\'s own columns and nothing of its slots, league or draw, and null for none', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [event.id], { status: ContestStatus.DRAFT });

        const row = await w.contests.findRowById(contestId);

        expect(row && Object.keys(row).sort()).toEqual(ROW_KEYS);
        expect(row).toMatchObject({ id: contestId, leagueId: league, status: ContestStatus.DRAFT, contestType: ContestType.TIERED });
        expect(await w.contests.findRowById(randomUUID())).toBeNull();
      });
    });

    describe('ContestRepository.findRowsByIds', () => {
      it('answers each named contest\'s own columns, leaving out one that is gone', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const first = await w.contest(league, [event.id]);
        const second = await w.contest(league, [event.id]);
        await w.contest(league, [event.id]);

        const rows = await w.contests.findRowsByIds([second, randomUUID(), first]);

        expect(ids(rows).sort(byText)).toEqual([first, second].sort(byText));
        expect(rows.map((row) => Object.keys(row).sort())).toEqual([ROW_KEYS, ROW_KEYS]);
        expect(await w.contests.findRowsByIds([])).toEqual([]);
      });
    });

    describe('ContestRepository.findWithCoverageById', () => {
      it('answers the contest\'s row and the slots it covers, with no league status, draw or squares Game, and null for none', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [event.id], { status: ContestStatus.DRAFT });

        const covered = await w.contests.findWithCoverageById(contestId);

        expect(covered && Object.keys(covered).sort()).toEqual(COVERAGE_KEYS);
        expect(covered).toMatchObject({ ...await w.contests.findRowById(contestId), sportEventIds: [event.id] });
        expect(covered?.coveredSlots.map((slot) => [slot.seasonSlotId, slot.sportEventId])).toEqual([[covered?.coveredSeasonSlotIds[0], event.id]]);
        expect(await w.contests.findWithCoverageById(randomUUID())).toBeNull();
      });
    });

    describe('ContestRepository.findWithDrawById', () => {
      it('answers the contest\'s coverage with its league\'s status, its draw and its squares Game, each undefined rather than left out while it has none, and null for no contest', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [event.id]);

        const contest = await w.contests.findWithDrawById(contestId);

        expect(contest && Object.keys(contest).sort()).toEqual(DRAW_KEYS);
        expect(contest).toEqual({ ...await w.contests.findWithCoverageById(contestId), leagueStatus: LeagueStatus.ACTIVE, drawnAt: undefined, squaresGame: undefined });
        expect(await w.contests.findWithDrawById(randomUUID())).toBeNull();
      });
    });

    describe('ContestRepository.findWithDrawByIds', () => {
      it('answers each named contest as the read of one does, leaving out one that is gone', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const first = await w.contest(league, [event.id]);
        const second = await w.contest(league, [event.id]);

        const contests = await w.contests.findWithDrawByIds([second, randomUUID(), first]);

        expect(ids(contests).sort(byText)).toEqual([first, second].sort(byText));
        expect(contests.find((contest) => contest.id === first)).toEqual(await w.contests.findWithDrawById(first));
        expect(await w.contests.findWithDrawByIds([])).toEqual([]);
      });
    });

    describe('ContestRepository.findWithSportById', () => {
      it('answers the contest with its draw, its Season\'s sport and that sport\'s URL segment, its Season\'s and sport league\'s names and its template\'s coverage mode, and null for none', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [event.id]);

        const contest = await w.contests.findWithSportById(contestId);

        expect(contest && Object.keys(contest).sort()).toEqual([...DRAW_KEYS, 'sport', 'sportUrlSegment', 'seasonName', 'sportLeagueName', 'coverageMode'].sort());
        // Its Season's and sport league's names, and how its template covers the Season (#3980).
        const { seasonName, sportLeagueName, ...rest } = expectDefined(contest ?? undefined);
        expect(rest).toEqual({ ...await w.contests.findWithDrawById(contestId), sport: Sport.GOLF, sportUrlSegment: 'golf', coverageMode: null });
        expect([typeof seasonName, typeof sportLeagueName]).toEqual(['string', 'string']);
        expect(await w.contests.findWithSportById(randomUUID())).toBeNull();
      });

      it('answers a configured contest\'s coverage mode as its template has it, and its Season\'s and sport league\'s own names', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [event.id]);
        await w.configure(contestId);

        const contest = expectDefined(await w.contests.findWithSportById(contestId) ?? undefined);
        const forEdit = expectDefined(await w.configurations.findForEditByContest(contestId) ?? undefined);

        expect(forEdit.coverageMode).not.toBeNull();
        expect(contest.coverageMode).toBe(forEdit.coverageMode);
        expect(contest.seasonName.length).toBeGreaterThan(0);
        expect(contest.sportLeagueName.length).toBeGreaterThan(0);
      });
    });

    describe('ContestRepository.findStatusSourceById', () => {
      it('answers what the status check reads of the contest, as its fuller read has it, and null for none', async () => {
        const w = world();
        const league = await w.league();
        const later = await w.event({ startDate: at(72) });
        const event = await w.event({ startDate: at(48) });
        const contestId = await w.contest(league, [later.id, event.id]);

        const source = await w.contests.findStatusSourceById(contestId);
        const contest = await w.contests.findWithDrawById(contestId);

        expect(source && Object.keys(source).sort()).toEqual(['contestType', 'drawnAt', 'squaresGame', 'coveredSlots'].sort());
        expect(source).toMatchObject({ contestType: contest?.contestType });
        expect(source?.coveredSlots).toEqual(contest?.coveredSlots.map(({ seasonSlotId, sportEventId, status, startsAt, locksAt, playOrder }) => ({ seasonSlotId, sportEventId, status, startsAt, locksAt, playOrder })));
        expect(await w.contests.findStatusSourceById(randomUUID())).toBeNull();
      });
    });

    describe('ContestRepository.findLiveIdsOnEvent', () => {
      it('answers the ids of the event\'s ACTIVE contests of the types named, oldest first', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const other = await w.event({ startDate: at(72) });
        const first = await w.contest(league, [event.id], { status: ContestStatus.ACTIVE });
        await w.contest(league, [event.id], { status: ContestStatus.OPEN });
        await w.contest(league, [event.id], { status: ContestStatus.ACTIVE, contestType: ContestType.RANDOM_DRAW });
        await w.contest(league, [other.id], { status: ContestStatus.ACTIVE });
        const last = await w.contest(await w.league(), [event.id], { status: ContestStatus.ACTIVE, contestType: ContestType.BUDGET_PICK });

        expect(await w.contests.findLiveIdsOnEvent(event.id, [ContestType.TIERED, ContestType.BUDGET_PICK])).toEqual([first, last]);
      });
    });

    describe('ContestRepository.findBySportEvent', () => {
      it('answers the contests covering the event in the statuses named, oldest first', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const other = await w.event({ startDate: at(72) });
        const open = await w.contest(league, [event.id]);
        const done = await w.contest(league, [event.id, other.id], { status: ContestStatus.COMPLETED });
        await w.contest(league, [other.id]);
        const every = Object.values(ContestStatus);
        expect(ids(await w.contests.findBySportEvent(event.id, every))).toEqual([open, done]);
        expect(ids(await w.contests.findBySportEvent(event.id, [ContestStatus.COMPLETED]))).toEqual([done]);
        expect(ids(await w.contests.findBySportEvent(event.id, every.filter((status) => status !== ContestStatus.COMPLETED)))).toEqual([open]);
      });
    });

    describe('ContestRepository.findCoveringEvent', () => {
      it('answers the contests covering the event in the statuses named, oldest first, each with its coverage and no league status, draw or squares Game', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const other = await w.event({ startDate: at(72) });
        const open = await w.contest(league, [event.id]);
        const live = await w.contest(await w.league(), [event.id, other.id], { status: ContestStatus.ACTIVE });
        await w.contest(league, [event.id], { status: ContestStatus.COMPLETED });
        await w.contest(league, [other.id]);

        const told = await w.contests.findCoveringEvent(event.id, [ContestStatus.OPEN, ContestStatus.ACTIVE]);

        expect(ids(told)).toEqual([open, live]);
        expect(told.map((contest) => Object.keys(contest).sort())).toEqual([COVERAGE_KEYS, COVERAGE_KEYS]);
        expect(told[1]).toEqual(await w.contests.findWithCoverageById(live));
      });
    });

    describe('ContestRepository.findBySportEvents', () => {
      it('answers each contest covering any of the events once, oldest first', async () => {
        const w = world();
        const league = await w.league();
        const one = await w.event({ startDate: at(48) });
        const two = await w.event({ startDate: at(72) });
        const three = await w.event({ startDate: at(96) });
        const first = await w.contest(league, [one.id, two.id]);
        const second = await w.contest(await w.league(), [two.id]);
        await w.contest(league, [three.id]);
        expect(ids(await w.contests.findBySportEvents([one.id, two.id]))).toEqual([first, second]);
        expect(await w.contests.findBySportEvents([])).toEqual([]);
      });
    });

    describe('ContestRepository.findLeagueContestsOnSportEvents', () => {
      it('answers the league\'s contests covering any of the events, oldest first, not another league\'s', async () => {
        const w = world();
        const league = await w.league();
        const one = await w.event({ startDate: at(48) });
        const two = await w.event({ startDate: at(72) });
        const first = await w.contest(league, [one.id]);
        const second = await w.contest(league, [two.id]);
        await w.contest(await w.league(), [one.id]);
        await w.contest(league, [(await w.event({ startDate: at(96) })).id]);
        expect(ids(await w.contests.findLeagueContestsOnSportEvents(league, [one.id, two.id]))).toEqual([first, second]);
      });
    });

    describe('ContestRepository.findLeagueCompletedOneEventContests', () => {
      it('answers the league\'s completed contests on one of the events alone, oldest first, as id and name: not one still running, one also covering another event, or another league\'s', async () => {
        const w = world();
        const league = await w.league();
        const one = await w.event({ startDate: at(48) });
        const two = await w.event({ startDate: at(72) });
        const first = await w.contest(league, [one.id], { status: ContestStatus.COMPLETED });
        const second = await w.contest(league, [two.id], { status: ContestStatus.COMPLETED });
        await w.contest(league, [one.id]);
        await w.contest(league, [one.id, two.id], { status: ContestStatus.COMPLETED });
        await w.contest(await w.league(), [one.id], { status: ContestStatus.COMPLETED });
        const found = await w.contests.findLeagueCompletedOneEventContests(league, [one.id, two.id]);
        expect(found.map((contest) => contest.id)).toEqual([first, second]);
        expect(found.every((contest) => Object.keys(contest).sort().join() === 'id,name')).toBe(true);
        expect(await w.contests.findLeagueCompletedOneEventContests(league, [])).toEqual([]);
      });
    });

    describe('ContestRepository.findDraftsLockingBy', () => {
      it('answers the drafts made by the time with a slot not cancelled whose lock falls in the window, oldest first', async () => {
        const w = world();
        const league = await w.league();
        const inWindow = await w.event({ startDate: at(2) });
        const later = await w.event({ startDate: at(10) });
        const before = await w.event({ startDate: at(-1) });
        const cancelled = await w.event({ startDate: at(3), slotStatus: SeasonSlotStatus.CANCELLED });
        const due = await w.contest(league, [inWindow.id], { status: ContestStatus.DRAFT });
        const alsoDue = await w.contest(await w.league(), [inWindow.id, later.id], { status: ContestStatus.DRAFT });
        const mine = [due, alsoDue,
          await w.contest(league, [later.id], { status: ContestStatus.DRAFT }),
          await w.contest(league, [before.id], { status: ContestStatus.DRAFT }),
          await w.contest(league, [cancelled.id], { status: ContestStatus.DRAFT }),
          await w.contest(league, [inWindow.id])];
        const query = { locksAfter: NOW, locksBy: at(4), createdBy: new Date(Date.now() + HOUR) };
        expect(among(ids(await w.contests.findDraftsLockingBy(query)), mine)).toEqual([due, alsoDue]);
        expect(among(ids(await w.contests.findDraftsLockingBy({ ...query, createdBy: new Date('2000-01-01T00:00:00.000Z') })), mine)).toEqual([]);
      });
    });

    describe('ContestRepository.findLeagueDraftsLockingBy', () => {
      it('answers the league\'s drafts with a slot locking in the window, not another league\'s', async () => {
        const w = world();
        const league = await w.league();
        const inWindow = await w.event({ startDate: at(2) });
        const due = await w.contest(league, [inWindow.id], { status: ContestStatus.DRAFT });
        await w.contest(await w.league(), [inWindow.id], { status: ContestStatus.DRAFT });
        const query = { locksAfter: NOW, locksBy: at(4), createdBy: new Date(Date.now() + HOUR) };
        expect(ids(await w.contests.findLeagueDraftsLockingBy(league, query))).toEqual([due]);
      });
    });

    describe('ContestRepository.findReminderCheckIdsDue', () => {
      it('answers the contests whose reminder check is due by the time, earliest first, not one with none or one later', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, later, none] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        await w.remindAt(first, at(-2));
        await w.remindAt(second, at(-1));
        await w.remindAt(later, at(1));
        await w.remindAt(none, null);
        expect(among(await w.contests.findReminderCheckIdsDue(NOW), [first, second, later, none])).toEqual([first, second]);
      });
    });

    describe('ContestRepository.moveStatus', () => {
      it('[leaves-others] makes its guarded move of the contest only from one of the statuses named, leaving another contest', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const draft = await w.contest(league, [event.id], { status: ContestStatus.DRAFT });
        const other = await w.contest(league, [event.id], { status: ContestStatus.DRAFT });
        expect(await w.contests.moveStatus([draft], { from: [ContestStatus.DRAFT], to: ContestStatus.OPEN, openedAt: NOW })).toEqual([draft]);
        expect(await w.contests.moveStatus([draft], { from: [ContestStatus.DRAFT], to: ContestStatus.OPEN, openedAt: NOW })).toEqual([]);
        expect([(await w.contests.findRowById(draft))?.status, (await w.contests.findRowById(other))?.status]).toEqual([ContestStatus.OPEN, ContestStatus.DRAFT]);
      });
    });

    describe('ContestRepository.deleteAbandonedDraftsBatch', () => {
      it('[leaves-others] deletes, in id order up to the limit, the drafts whose every slot started before the cutoff, answering each one', async () => {
        const w = world();
        const league = await w.league();
        const old = await w.event({ startDate: new Date('2001-01-01T00:00:00.000Z') });
        const older = await w.event({ startDate: new Date('2000-01-01T00:00:00.000Z') });
        const recent = await w.event({ startDate: at(48) });
        const abandoned = [await w.contest(league, [old.id], { status: ContestStatus.DRAFT }), await w.contest(league, [older.id, old.id], { status: ContestStatus.DRAFT })];
        const halfStarted = await w.contest(league, [old.id, recent.id], { status: ContestStatus.DRAFT });
        const opened = await w.contest(league, [old.id]);
        const deleted = await w.contests.deleteAbandonedDraftsBatch(new Date('2002-01-01T00:00:00.000Z'), 10_000);
        expect(among(ids(deleted), [...abandoned, halfStarted, opened])).toEqual([...abandoned].sort(byText));
        expect(deleted.find((row) => row.id === abandoned[0])?.leagueId).toBe(league);
        expect([await w.contests.findWithDrawById(abandoned[0] ?? ''), (await w.contests.findWithDrawById(halfStarted))?.id, (await w.contests.findWithDrawById(opened))?.id]).toEqual([null, halfStarted, opened]);
      });
    });

    describe('ContestConfigurationRepository.findForEditByContest', () => {
      it('answers the contest\'s whole configuration with its template, as the edit page and a coverage change read it, and null for a contest with none', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        const configuration = await w.configure(configured);

        const forEdit = await w.configurations.findForEditByContest(configured);

        expect(forEdit?.id).toBe(configuration);
        expect(forEdit && Object.keys(forEdit)).toEqual(expect.arrayContaining(['templateId', 'coverageMode', 'rules', 'scoring', 'tiebreaker', 'maxEntriesPerSquad']));
        expect(await w.configurations.findForEditByContest(bare)).toBeNull();
      });
    });

    describe('ContestConfigurationRepository.findRulesByContest', () => {
      it('answers the contest\'s rules alone, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findRulesByContest(configured)).toEqual(whole.rules);
        expect(await w.configurations.findRulesByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findRosterRulesByContest', () => {
      it('answers the contest\'s rules and coverage mode, with no tiebreaker or scoring, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findRosterRulesByContest(configured)).toEqual({ rules: whole.rules, coverageMode: whole.coverageMode });
        expect(await w.configurations.findRosterRulesByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findPickSetupByContest', () => {
      it('answers the contest\'s rules, coverage mode and tiebreaker and nothing of its scoring, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findPickSetupByContest(configured)).toEqual({ rules: whole.rules, coverageMode: whole.coverageMode, tiebreaker: whole.tiebreaker });
        expect(await w.configurations.findPickSetupByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findGamePickRulesByContest', () => {
      it('answers the contest\'s rules and tiebreaker and nothing of its scoring or coverage mode, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findGamePickRulesByContest(configured)).toEqual({ rules: whole.rules, tiebreaker: whole.tiebreaker });
        expect(await w.configurations.findGamePickRulesByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findScoringSetupByContest', () => {
      it('answers the contest\'s rules, scoring and tiebreaker, with no coverage mode, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findScoringSetupByContest(configured)).toEqual({ rules: whole.rules, scoring: whole.scoring, tiebreaker: whole.tiebreaker });
        expect(await w.configurations.findScoringSetupByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findRosterScoringByContest', () => {
      it('answers the contest\'s rules, coverage mode, scoring and tiebreaker, without its template id or entry limit, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findRosterScoringByContest(configured)).toEqual({ rules: whole.rules, coverageMode: whole.coverageMode, scoring: whole.scoring, tiebreaker: whole.tiebreaker });
        expect(await w.configurations.findRosterScoringByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findBracketScoringByContest', () => {
      it('answers the contest\'s scoring and tiebreaker, and none of its rules, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findBracketScoringByContest(configured)).toEqual({ scoring: whole.scoring, tiebreaker: whole.tiebreaker });
        expect(await w.configurations.findBracketScoringByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findScoringDefinitionByContest', () => {
      it('answers which definition the contest scores by, and none of its settings, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findScoringDefinitionByContest(configured)).toEqual(whole.scoring.scoringDefinition);
        expect(await w.configurations.findScoringDefinitionByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findSummarySettingsByContest', () => {
      it('answers the contest\'s rules, scoring and entry limit, no limit as null, and null for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);
        const whole = expectDefined(await w.configurations.findForEditByContest(configured));

        expect(await w.configurations.findSummarySettingsByContest(configured)).toEqual({ rules: whole.rules, scoring: whole.scoring, maxEntriesPerSquad: null });
        expect(await w.configurations.findSummarySettingsByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findTiebreakerByContest', () => {
      it('answers null for a contest whose configuration has no tiebreaker, and for one with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);

        expect(await w.configurations.findTiebreakerByContest(configured)).toEqual(null);
        expect(await w.configurations.findTiebreakerByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findEntryLimitByContest', () => {
      it('answers no limit as a null limit, and null itself for a contest with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);

        expect(await w.configurations.findEntryLimitByContest(configured)).toEqual({ maxEntriesPerSquad: null });
        expect(await w.configurations.findEntryLimitByContest(bare)).toEqual(null);
      });
    });

    describe('ContestConfigurationRepository.findRulesByContests', () => {
      it('answers each named contest\'s rules by its id, leaving out a contest with no configuration and one not asked for', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, bare, notAsked] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        for (const contestId of [first, second, notAsked]) await w.configure(contestId);

        const read = await w.configurations.findRulesByContests([first, second, bare]);

        expect(read).toEqual(new Map([[first, await w.configurations.findRulesByContest(first)], [second, await w.configurations.findRulesByContest(second)]]));
        expect(await w.configurations.findRulesByContests([])).toEqual(new Map());
      });
    });

    describe('ContestConfigurationRepository.findTiebreakersByContests', () => {
      it('leaves out a contest whose configuration has no tiebreaker and one with no configuration', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const configured = await w.contest(league, [event.id]);
        const bare = await w.contest(league, [event.id]);
        await w.configure(configured);

        expect(await w.configurations.findTiebreakersByContests([configured, bare])).toEqual(new Map());
        expect(await w.configurations.findTiebreakersByContests([])).toEqual(new Map());
      });
    });

    describe('ContestConfigurationRepository.findScoringSetupByContests', () => {
      it('answers each named contest\'s scoring setup by its id, as the read of one does, leaving out a contest with no configuration and one not asked for', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, bare, notAsked] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        for (const contestId of [first, second, notAsked]) await w.configure(contestId);

        const read = await w.configurations.findScoringSetupByContests([first, second, bare]);

        expect(read).toEqual(new Map([[first, await w.configurations.findScoringSetupByContest(first)], [second, await w.configurations.findScoringSetupByContest(second)]]));
        expect(await w.configurations.findScoringSetupByContests([])).toEqual(new Map());
      });
    });

    describe('ContestConfigurationRepository.findRosterScoringByContests', () => {
      it('answers each named contest\'s roster scoring by its id, as the read of one does, leaving out a contest with no configuration and one not asked for', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, bare, notAsked] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        for (const contestId of [first, second, notAsked]) await w.configure(contestId);

        const read = await w.configurations.findRosterScoringByContests([first, second, bare]);

        expect(read).toEqual(new Map([[first, await w.configurations.findRosterScoringByContest(first)], [second, await w.configurations.findRosterScoringByContest(second)]]));
        expect(await w.configurations.findRosterScoringByContests([])).toEqual(new Map());
      });
    });

    describe('ContestConfigurationRepository.findBracketScoringByContests', () => {
      it('answers each named contest\'s bracket scoring by its id, as the read of one does, leaving out a contest with no configuration and one not asked for', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, bare, notAsked] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        for (const contestId of [first, second, notAsked]) await w.configure(contestId);

        const read = await w.configurations.findBracketScoringByContests([first, second, bare]);

        expect(read).toEqual(new Map([[first, await w.configurations.findBracketScoringByContest(first)], [second, await w.configurations.findBracketScoringByContest(second)]]));
        expect(await w.configurations.findBracketScoringByContests([])).toEqual(new Map());
      });
    });

    describe('ContestConfigurationRepository.findEntryLimitsByContests', () => {
      it('answers each named contest\'s entry limit by its id, leaving out a contest with no configuration and one not asked for', async () => {
        const w = world();
        const league = await w.league();
        const event = await w.event({ startDate: at(48) });
        const [first, second, bare, notAsked] = [await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id]), await w.contest(league, [event.id])];
        for (const contestId of [first, second, notAsked]) await w.configure(contestId);

        const read = await w.configurations.findEntryLimitsByContests([first, second, bare]);

        expect(read).toEqual(new Map([[first, { maxEntriesPerSquad: null }], [second, { maxEntriesPerSquad: null }]]));
        expect(await w.configurations.findEntryLimitsByContests([])).toEqual(new Map());
      });
    });

    describe('SportEventRepository.findDraftsWithSlotStartingWithin', () => {
      it('answers the draft events with a slot not cancelled whose posted start falls in the window, by start, though the feed calls the slot under way early', async () => {
        const w = world();
        const due = await w.event({ startDate: at(2), status: SportEventStatus.DRAFT });
        const released = await w.event({ startDate: at(2) });
        const tooLate = await w.event({ startDate: at(10), status: SportEventStatus.DRAFT });
        const cancelled = await w.event({ startDate: at(3), status: SportEventStatus.DRAFT, slotStatus: SeasonSlotStatus.CANCELLED });
        const feedEarly = await w.event({ startDate: at(3), status: SportEventStatus.DRAFT, slotStatus: SeasonSlotStatus.IN_PROGRESS });
        const passed = await w.event({ startDate: at(-1), status: SportEventStatus.DRAFT });
        const answered = ids(await w.events.findDraftsWithSlotStartingWithin(NOW, at(4)));
        expect(among(answered, [due.id, released.id, tooLate.id, cancelled.id, feedEarly.id, passed.id])).toEqual([due.id, feedEarly.id]);
      });
    });

    describe('SportEventRepository.findSlots', () => {
      it('answers each event\'s Season slots, and none for an event asked about with none', async () => {
        const w = world();
        const one = await w.event({ startDate: at(24) });
        const two = await w.event({ startDate: at(48), slotStatus: SeasonSlotStatus.CANCELLED });
        const slots = await w.events.findSlots([one.id, two.id, randomUUID()]);
        expect([one.id, two.id].map((id) => slots.get(id)?.map((slot) => [slot.status, slot.startsAt])))
          .toEqual([[[SeasonSlotStatus.SCHEDULED, at(24)]], [[SeasonSlotStatus.CANCELLED, at(48)]]]);
        expect([...slots.values()].flat()).toHaveLength(2);
      });
    });
  },
);

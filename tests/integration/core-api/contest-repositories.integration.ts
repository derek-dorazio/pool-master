import { seedContest as seedContestRow, seedEvent as seedEventRow, seedLeague as seedLeagueRow } from '../contracts/postgres-rows';
import { asTestLaidJob, viaJobHandler, calledVia, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { randomUUID } from 'node:crypto';
import { JobSchedule, BackgroundJobStatus, BackgroundJobType, contestEntrySlotStatus, ContestEntryStatus, ContestStatus, entrySlotIdsOf, LeagueStatus, eventOfCoveredSlot, type ContestEntry, LeaguePaymentKind, ContestType, ScoringDefinition, SeasonSlotStatus, Sport, TemplateCoverageMode, type ContestRules, type ContestScoring, TiebreakerKind, EmailSubjectKind, EventNoticeStage, emailSlotSet, type EmailSubject, SurvivorWeekOutcome, SurvivorWeekCause, onlyOne, startingSlotOf, type ContestCoveredSlot } from '@poolmaster/shared/domain';
import { RosterPickPool, type ContestCreate, type ContestEntrySlotStandingWrite, type EmailMessageRecord, type SurvivorSettledSeason, type SurvivorSettledWeek } from '@poolmaster/shared/db';
import {
  
  type PrismaEmailMessageRepository,
  coversEventWhere,
} from '../../../packages/core-api/src/adapters';
import { LOCK_LIMIT, recordStatements, statementCounts, statementParams, statementShape, StatementVerb, statementsOn, expectCountsWithin } from '../statement-log';
import { expectSameStatementCount } from '../query-scaling';
import { createEventLifecycleService } from '../../../packages/core-api/src/modules/events/wiring';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import {
  asJobUnit,
  asWriteRouteCalls,
  asWriteRoute,
  integrationSettlementWiring,
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  integrationDueSweeps,
  integrationEventPages,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationSyncFindings,
  endJobAnswer, integrationAdapters, integrationContestService, integrationNoticeOfferings, integrationTiers,
  asRootAdminRequest,
  integrationEmailOutboxDeps,
  integrationOwners,
} from '../helpers';
import { waitUntilBlockedBy } from '../contest-lock';
import { createEventOnRoundSlots, fixtureSeasonId, freshEventEdition, keyedSlotDefinitionId } from '../../support/event-edition';
import { makeSeasonCurrent } from '../../support/current-season';
import { mockFn } from '../../support/mock-fn';
import { eventLocksAt } from '../../support/lock-rows';
import { refreshEventLocks } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, type BackgroundJobAnswer } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { recheckRemindersJobHandler, RecheckRemindersOf } from '../../../packages/core-api/src/modules/notifications/recheck-reminders-job';
import { expectSecondRunWritesNothing } from '../run-twice';
import { ContestLiveStandingsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { CommissionerNoticeJobPayloadSchema, CommissionerNoticeOf, CommissionerNoticesJobPayloadSchema, commissionerNoticeJob } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-job';
import { commissionerNoticeJobHandler, commissionerNoticesJobHandler } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-job-handler';
import { whileTableRefuses } from '../refused-writes';
import { contestStartedEmailsJob, createCommissionerNotices, createContestEmailJobs, createContestNotices, createEntryReminders, createLiveStandings } from '../../../packages/core-api/src/modules/notifications';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { fakeLogger } from '../../support/fake-logger';
import { contestEntryRemindersJobHandler } from '../../../packages/core-api/src/modules/notifications/entry-reminders-job-handler';
import { contestTemplateId, coverageOfEvents, createContestRow, fixtureTemplateId, withFixtureConfiguration, writeFixtureConfiguration, standingSlotOfEventRow, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { leftoverConfigurationRowIds } from '../../support/leftover-configuration-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { participantLeagueId } from '../../support/participant-league';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { newScoringConfigurationId, newTemplateScoringConfigurationId, templateScoringConfigurationId } from '../../support/scoring-configuration';
import { playerPickTemplate } from '../../support/player-pick-template';
import { newRulesConfigurationId, newTemplateRulesConfigurationId, storedRulesOf, templateRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { createEventRounds, createSlottedEvent } from '../../support/slotted-events';
import { dateSyncedSlot } from '../../support/test-slots';
import { raiseSlotResultsRevision, setEventSlotsStatusByHand, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { createMatchRow, rowSideId, rowSideTeam } from '../../support/match-rows';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { enqueueOne } from '../../support/enqueue-one';
import { standingsEmailPositionHeldOpen } from '../../support/unreachable-states';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// The contest-cluster ports (#247) against real Postgres: what each read returns and in what
// order, what each write leaves behind, and that deleting a contest takes everything under it.
// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

function repos() {
  return {
    contests: asWriteRouteCalls(integrationAdapters().contests),
    entries: asWriteRouteCalls(integrationAdapters().contestEntries),
    entriesWithSquads: integrationAdapters().entriesWithSquads,
    picks: asWriteRouteCalls(integrationAdapters().contestEntryPicks),
    rosterPicks: asWriteRouteCalls(integrationAdapters().rosterPicks),
    standings: asWriteRouteCalls(integrationOwners().contests.contestEntryStandings),
    slotStandings: asWriteRouteCalls(integrationOwners().contests.contestEntrySlotStandings),
  };
}

/** A league with two squads, and a golf event with three golfers on its field. */
async function createLeagueAndEvent() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Contest Repo ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `CREPO${suffix.toUpperCase()}`, name: `Contest Repo League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const [alpha, bravo] = await Promise.all([
    prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Alpha ${suffix}` } }),
    prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Bravo ${suffix}` } }),
  ]);
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear: 2026 })), name: `Contest Repo Open ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-06-04T12:00:00.000Z'), endsAt: new Date('2026-06-07T12:00:00.000Z') }] });
  const field = [];
  for (const name of ['Golfer One', 'Golfer Two', 'Golfer Three']) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `${name} ${suffix}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({
      data: { sportEventId: event.id, participantId: participant.id },
    }));
  }
  return { owner, league, squads: [alpha, bravo] as const, event, field, suffix };
}

/** A second golf event with a two-golfer field, starting after the first. */
async function createLaterEvent(suffix: string, startDate = new Date('2026-07-16T12:00:00.000Z')) {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear: startDate.getUTCFullYear() })), name: `Contest Repo Later Open ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: startDate }] });
  const field = [];
  for (const name of ['Later One', 'Later Two']) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `${name} ${suffix}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({
      data: { sportEventId: event.id, participantId: participant.id },
    }));
  }
  return { event, field };
}

async function createContest(
  leagueId: string,
  sportEventId: string | readonly string[],
  name: string,
  status: ContestStatus = ContestStatus.ACTIVE,
  // A roster contest keeps one row per entry; a pick'em pool one per covered slot (#2016).
  contestType: ContestType = ContestType.TIERED,
) {
  return createContestRow(getPrisma(), repos().contests, {
    leagueId,
    sportEventIds: typeof sportEventId === 'string' ? [sportEventId] : [...sportEventId],
    name,
    status,
    contestType,
  });
}

/** Stores these contests' covered slots again latest first (the fixture stores them by start), so the order a read answers is its own. */
async function storeSlotsLatestFirst(contest: { id: string } | { leagueId: string }): Promise<void> {
  const prisma = getPrisma();
  const stored = await prisma.contestSeasonSlot.findMany({
    where: { contest },
    orderBy: { seasonSlot: { startsAt: 'desc' } },
    select: { id: true, contestId: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionSlotId: true },
  });
  await prisma.contestSeasonSlot.deleteMany({ where: { id: { in: stored.map(({ id }) => id) } } });
  await prisma.contestSeasonSlot.createMany({ data: stored });
}

/** A contest expansion to `entriesPerContest` with its $0 payment history line, as a root admin grant writes them (#980). */
async function addExpansion(leagueId: string, contestId: string, entriesPerContest: number) {
  const prisma = getPrisma();
  const payment = await prisma.leaguePayment.create({
    data: { leagueId, contestId, kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT, amountCents: 0, description: `Up to ${entriesPerContest} entries, given free` },
  });
  await prisma.contestExpansion.create({ data: { contestId, entriesPerContest, paymentId: payment.id } });
}

/** The contest's covered slots an entry gets a row for (`entrySlotIdsOf`), as the service hands them to the port. */
async function entrySlotIdsOfContest(contestId: string): Promise<string[]> {
  return entrySlotIdsOf(expectDefined(await repos().contests.findWithCoverageById(contestId)));
}

/** The contest's covered slot that holds an entry's status for the event (#2016). */
async function entrySlotOf(contestId: string, sportEventId: string): Promise<string> {
  return expectDefined(entrySlotOfEventInFixture(expectDefined(await repos().contests.findWithCoverageById(contestId)), sportEventId));
}

/** An entry made through the port, so it carries a DRAFT status row on each of its contest's entry slots, as production's do. */
async function createEntry(contestId: string, squadId: string, entryNumber: number, name: string) {
  const result = await repos().entries.create({ contestId, squadId, nameOf: () => name, contestSeasonSlotIds: await entrySlotIdsOfContest(contestId) }, { entriesPerContest: () => null, entriesPerSquad: null });
  if (result.status !== 'created') throw new Error(`seed: entry ${name} refused (${result.status})`);
  // The port numbers the entry past the team's highest. Ordering tests seed entries out of
  // number order, so the fixture sets the number it names afterwards.
  if (result.entry.entryNumber === entryNumber) return result.entry;
  await getPrisma().contestEntry.update({ where: { id: result.entry.id }, data: { entryNumber } });
  return { ...result.entry, entryNumber };
}

/** Submits one event of an entry on the event's entry slot, as a submit writes it: SUBMITTED, stamped `at`. */
async function submitEntryEvent(entryId: string, sportEventId: string, at: Date) {
  const { contestId } = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entryId }, select: { contestId: true } });
  const contestSeasonSlotId = await entrySlotOf(contestId, sportEventId);
  await getPrisma().contestEntrySlot.upsert({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: entryId, contestSeasonSlotId } },
    create: { contestEntryId: entryId, contestId, contestSeasonSlotId, status: 'SUBMITTED', submittedAt: at },
    update: { status: 'SUBMITTED', submittedAt: at },
  });
}

/** An entry's statuses as [event, status] pairs, by event id: each slot row named by the event it holds. */
/** Sets the named contests' next reminder check directly, as a fixture: the repository rechecks only by event or every open contest. */
async function setReminderCheck(contestIds: readonly string[], at: Date) {
  await getPrisma().contest.updateMany({ where: { id: { in: [...contestIds] } }, data: { nextReminderAt: at } });
}

async function byEvent(entry: ContestEntry) {
  const contest = expectDefined(await repos().contests.findWithDrawById(entry.contestId));
  return entry.slots
    .map((row) => [expectDefined(eventOfCoveredSlot(contest, row.contestSeasonSlotId)), row.status])
    .sort(([left], [right]) => left.localeCompare(right));
}

/**
 * The entry reminders as the app runs them (#2848): `sweep(now)` is one sweep at `now`, which
 * queues each due contest's check as a CONTEST_ENTRY_REMINDERS job, then runs every job queued,
 * each at the same time.
 */
function entryReminderSweeps(options: Pick<Parameters<typeof createEntryReminders>[1], 'email' | 'readConfig'>) {
  const jobs = integrationBackgroundJobs();
  const reminders = createEntryReminders(integrationAdapters(), { tiers: integrationTiers(), sends: integrationOwners().contests.contestEntryReminderSends, ...options, appBaseUrl: 'https://app.example.test' });
  // The sweep is built apart, from its due read and the job starter only (#3415).
  const reminderSweep = integrationDueSweeps(getAppPrisma(), { jobs: jobs.queue, ...options }).ENTRY_REMINDERS;
  // One runner for every sweep, each job run at the time of the sweep that queued it.
  let sweptAt = new Date(0);
  const runner = jobs.runWith({ CONTEST_ENTRY_REMINDERS: contestEntryRemindersJobHandler(reminders, () => sweptAt) });
  return {
    async sweep(now: Date): Promise<void> {
      sweptAt = now;
      await asJobUnit(() => reminderSweep.queueDue(now));
      await runner.drain();
    },
  };
}

describe('ContestRepository', () => {
  it('creates a contest and reads it back with its event\'s sport', async () => {
    const { league, event } = await createLeagueAndEvent();

    const created = await createContest(league.id, event.id, 'Created Contest', ContestStatus.DRAFT);

    expect(created).toEqual(expect.objectContaining({
      leagueId: league.id,
      sportEventIds: [event.id],
      name: 'Created Contest',
      status: ContestStatus.DRAFT,
      contestType: 'TIERED',
      sport: Sport.GOLF,
    }));
    await expect(repos().contests.findWithSportById(created.id)).resolves.toEqual(created);
  });

  describe('by its id, at each depth a caller reads it (#3986)', () => {
    it('reads a contest covering no slot at every depth: empty coverage, no draw and no Game, and still its Season\'s sport', async () => {
      const { league } = await createLeagueAndEvent();
      const { id } = await createContest(league.id, [], 'Covers Nothing', ContestStatus.DRAFT);
      const { contests } = repos();

      const row = expectDefined(await contests.findRowById(id));
      expect(row).toMatchObject({ id, leagueId: league.id, name: 'Covers Nothing', status: ContestStatus.DRAFT });
      const covered = { ...row, sportEventIds: [], coveredSlotDefinitionIds: [], coveredSeasonSlotIds: [], coveredSlots: [] };
      const withDraw = { ...covered, leagueStatus: LeagueStatus.ACTIVE, drawnAt: undefined, squaresGame: undefined };
      await expect(contests.findWithCoverageById(id)).resolves.toEqual(covered);
      await expect(contests.findWithDrawById(id)).resolves.toEqual(withDraw);
      // Its Season's and sport league's names ride on the same read; with no configuration it has no coverage mode (#3980).
      const withSport = await contests.findWithSportById(id);
      const { seasonName, sportLeagueName, ...rest } = withSport ?? { seasonName: '', sportLeagueName: '' };
      expect(rest).toEqual({ ...withDraw, sport: Sport.GOLF, sportUrlSegment: 'golf', coverageMode: null });
      expect([seasonName.length > 0, sportLeagueName.length > 0]).toEqual([true, true]);
    });

    it('reads a contest\'s row in one statement on contests alone, and its page in one joined statement', async () => {
      const { league, event } = await createLeagueAndEvent();
      const { id } = await createContest(league.id, event.id, 'Counted Reads', ContestStatus.OPEN);

      const selectsOf = async (read: () => Promise<unknown>) => (await recordStatements(read)).statements.map(({ sql }) => sql).filter((sql) => sql.startsWith('SELECT "'));

      const row = await selectsOf(() => repos().contests.findRowById(id));
      const page = await selectsOf(() => repos().contests.findWithSportById(id));

      expect([row.length, page.length]).toEqual([1, 1]);
      expect([row.join().includes('JOIN'), page.join().includes('JOIN')]).toEqual([false, true]);
    });

    it('findStatusSourceById reads what the status check needs in one joined statement that loads no event and no entry, its slots in play order (#4095)', async () => {
      const { league, squads, event, suffix } = await createLeagueAndEvent();
      const later = await createLaterEvent(suffix);
      const contest = await createContest(league.id, [later.event.id, event.id], 'Watched', ContestStatus.OPEN);
      await createEntry(contest.id, squads[0].id, 1, 'Watcher');
      const { contests } = repos();

      const { result, statements } = await recordStatements(() => contests.findStatusSourceById(contest.id));
      const stored = expectDefined(await contests.findWithDrawById(contest.id));

      expect(statementCounts(statements)).toEqual([['SELECT contests', 1]]);
      expect(statements.map(({ sql }) => sql).join()).not.toMatch(/"sport_events"|"contest_entries"|"contest_entry_/);
      expect(result).toEqual({
        typeDefinition: typeDefinitionOf(ContestType.TIERED),
        drawnAt: undefined,
        squaresGame: undefined,
        coveredSlots: stored.coveredSlots.map(({ seasonSlotId, sportEventId, status, startsAt, locksAt, playOrder }) => ({ seasonSlotId, sportEventId, status, startsAt, locksAt, playOrder })),
      });
      expect(result?.coveredSlots.map(({ sportEventId }) => sportEventId)).toEqual([event.id, later.event.id]);
      await expect(contests.findStatusSourceById(randomUUID())).resolves.toBeNull();
    });
  });

  describe('where a contest starts (#4211)', () => {
    /** Every read that answers a contest's slots with their play order, each answering the one contest asked about. */
    const READS: Record<string, (asked: { contestId: string; leagueId: string; squadId: string; eventId: string; now: Date }) => Promise<{ coveredSlots: readonly Pick<ContestCoveredSlot, 'sportEventId' | 'playOrder'>[] } | null | undefined>> = {
      findWithCoverageById: ({ contestId }) => repos().contests.findWithCoverageById(contestId),
      findWithDrawById: ({ contestId }) => repos().contests.findWithDrawById(contestId),
      findWithSportById: ({ contestId }) => repos().contests.findWithSportById(contestId),
      findStatusSourceById: ({ contestId }) => repos().contests.findStatusSourceById(contestId),
      findWithDrawByIds: async ({ contestId }) => onlyOne(await repos().contests.findWithDrawByIds([contestId]), 'contest'),
      findCurrentEnteredBySquad: async ({ squadId }) => onlyOne(await repos().contests.findCurrentEnteredBySquad(squadId), 'contest'),
      findCurrentByLeague: async ({ leagueId, now }) => onlyOne(await repos().contests.findCurrentByLeague(leagueId, now), 'contest'),
      findBySportEvent: async ({ eventId }) => onlyOne(await repos().contests.findBySportEvent(eventId, [ContestStatus.OPEN]), 'contest'),
      findCoveringEvent: async ({ eventId }) => onlyOne(await repos().contests.findCoveringEvent(eventId, [ContestStatus.OPEN]), 'contest'),
      findBySportEvents: async ({ eventId }) => onlyOne(await repos().contests.findBySportEvents([eventId]), 'contest'),
      findLeagueContestsOnSportEvents: async ({ leagueId, eventId }) => onlyOne(await repos().contests.findLeagueContestsOnSportEvents(leagueId, [eventId]), 'contest'),
      findDraftsLockingBy: async ({ contestId }) => (await repos().contests.findDraftsLockingBy(EVERY_DRAFT)).find(({ id }) => id === contestId),
      findLeagueDraftsLockingBy: async ({ leagueId }) => onlyOne(await repos().contests.findLeagueDraftsLockingBy(leagueId, EVERY_DRAFT), 'contest'),
      findReminderCheckDue: ({ contestId, now }) => repos().contests.findReminderCheckDue(contestId, now),
    };
    const EVERY_DRAFT = { locksAfter: new Date('2026-01-01T00:00:00.000Z'), locksBy: new Date('2027-01-01T00:00:00.000Z'), createdBy: new Date('2100-01-01T00:00:00.000Z') };

    it.each(Object.keys(READS))('%s answers the covered slots in play order, each with its place in it, when the later one was stored first', async (read) => {
      const { league, squads, event, suffix } = await createLeagueAndEvent();
      const later = await createLaterEvent(suffix);
      // The drafts reads ask only for drafts; every other read reaches an open contest.
      const contest = await createContest(league.id, [event.id, later.event.id], 'Starts First', read.includes('Drafts') ? ContestStatus.DRAFT : ContestStatus.OPEN);
      await createEntry(contest.id, squads[0].id, 1, 'Entered');
      const now = new Date('2026-06-01T12:00:00.000Z');
      const prisma = getPrisma();
      await prisma.contest.update({ where: { id: contest.id }, data: { nextReminderAt: now } });
      await storeSlotsLatestFirst({ id: contest.id });

      const answered = expectDefined(await expectDefined(READS[read])({ contestId: contest.id, leagueId: league.id, squadId: squads[0].id, eventId: event.id, now }));

      expect(answered.coveredSlots.map(({ sportEventId, playOrder }) => [sportEventId, playOrder])).toEqual([[event.id, 0], [later.event.id, 1]]);
      expect(startingSlotOf(answered)?.sportEventId).toBe(event.id);
    });
  });

  it('finds an event\'s contests in the statuses asked for, oldest first, and leaves the others out', async () => {
    const { league, event } = await createLeagueAndEvent();
    await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
    const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
    const live = await createContest(league.id, event.id, 'Live', ContestStatus.ACTIVE);
    await createContest(league.id, event.id, 'Completed', ContestStatus.COMPLETED);

    const pending = await repos().contests.findBySportEvent(event.id, [ContestStatus.OPEN, ContestStatus.ACTIVE]);

    expect(pending.map((contest) => contest.id)).toEqual([open.id, live.id]);
    const covering = await repos().contests.findCoveringEvent(event.id, [ContestStatus.OPEN, ContestStatus.ACTIVE]);
    expect(covering.map((contest) => [contest.id, contest.sportEventIds])).toEqual([[open.id, [event.id]], [live.id, [event.id]]]);
  });

  describe('entry reminder checks (#1170)', () => {
    const nextReminderAtOf = async (contestId: string) =>
      (await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { nextReminderAt: true } })).nextReminderAt;

    it('sets the first check as a contest opens, and answers only the contests whose check has come, oldest check first, in any status', async () => {
      const { league, event } = await createLeagueAndEvent();
      const draft = await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
      const openedAt = new Date('2026-06-01T12:00:00.000Z');
      await asWriteRoute(() => repos().contests.moveStatus([draft.id], { from: [ContestStatus.DRAFT], to: ContestStatus.OPEN, openedAt, nextReminderAt: openedAt }));
      const finished = await createContest(league.id, event.id, 'Finished', ContestStatus.COMPLETED);
      const later = await createContest(league.id, event.id, 'Later', ContestStatus.OPEN);
      await getPrisma().contest.update({ where: { id: finished.id }, data: { nextReminderAt: new Date('2026-05-31T12:00:00.000Z') } });
      await getPrisma().contest.update({ where: { id: later.id }, data: { nextReminderAt: new Date('2026-06-02T12:00:00.000Z') } });

      const now = new Date('2026-06-01T12:30:00.000Z');
      const dueIds = await repos().contests.findReminderCheckIdsDue(now);
      const [finishedDue, draftDue, laterDue] = await Promise.all([finished, draft, later].map((contest) => repos().contests.findReminderCheckDue(contest.id, now)));

      const ours = new Set([draft.id, finished.id, later.id]);
      expect(dueIds.filter((id) => ours.has(id))).toEqual([finished.id, draft.id]);
      expect([finishedDue?.sportEventIds, draftDue?.sportEventIds, laterDue]).toEqual([[event.id], [event.id], null]);
      await expect(nextReminderAtOf(draft.id)).resolves.toEqual(openedAt);
    });

    it('[leaves-others] scheduleReminderCheck sets one contest its next check, or clears it, leaving the other contests\' checks as they were', async () => {
      const { league, event } = await createLeagueAndEvent();
      const contests = await Promise.all(['A', 'B', 'C'].map((name) => createContest(league.id, event.id, name, ContestStatus.OPEN)));
      const sweptAt = new Date('2026-06-01T12:00:00.000Z');
      await setReminderCheck(contests.map((contest) => contest.id), sweptAt);
      const at = new Date('2026-06-02T12:00:00.000Z');
      const [a, b] = contests;
      await asWriteRoute(() => repos().contests.scheduleReminderCheck({ contestId: a.id, at }, sweptAt));
      await repos().contests.scheduleReminderCheck({ contestId: b.id, at: null }, sweptAt);

      await expect(Promise.all(contests.map((contest) => nextReminderAtOf(contest.id)))).resolves.toEqual([at, null, sweptAt]);
    });

    it('keeps a recheck made while the contest\'s job ran instead of the time the job worked out from the old schedule', async () => {
      const { league, event } = await createLeagueAndEvent();
      const contest = await createContest(league.id, event.id, 'Moved', ContestStatus.OPEN);
      const sweptAt = new Date('2026-06-01T12:00:00.000Z');
      await setReminderCheck([contest.id], sweptAt);
      // An admin moves the event's start after the sweep read the contest.
      const rechecked = new Date('2026-06-01T12:00:05.000Z');
      await asWriteRoute(() => repos().contests.recheckRemindersOnEvent(event.id, rechecked));

      await repos().contests.scheduleReminderCheck({ contestId: contest.id, at: new Date('2026-06-03T12:00:00.000Z') }, sweptAt);

      await expect(nextReminderAtOf(contest.id)).resolves.toEqual(rechecked);
    });

    it('[leaves-others] recheckRemindersOnEvent rechecks only the open and live contests on the event, leaving drafts, finished contests and other events alone', async () => {
      const { league, event, suffix } = await createLeagueAndEvent();
      const other = await createLaterEvent(suffix);
      const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
      const live = await createContest(league.id, [event.id, other.event.id], 'Live', ContestStatus.ACTIVE);
      const draft = await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
      const done = await createContest(league.id, event.id, 'Done', ContestStatus.COMPLETED);
      const elsewhere = await createContest(league.id, other.event.id, 'Elsewhere', ContestStatus.OPEN);
      const at = new Date('2026-06-01T12:00:00.000Z');

      await asWriteRoute(() => repos().contests.recheckRemindersOnEvent(event.id, at));

      await expect(Promise.all([open, live, draft, done, elsewhere].map((contest) => nextReminderAtOf(contest.id)))).resolves.toEqual([at, at, null, null, null]);
    });

    it('[leaves-others] recheckRemindersOfOpenContests rechecks every open and live contest on any event, leaving drafts and finished contests alone', async () => {
      const { league, event, suffix } = await createLeagueAndEvent();
      const other = await createLaterEvent(suffix);
      const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
      const live = await createContest(league.id, other.event.id, 'Live', ContestStatus.ACTIVE);
      const draft = await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
      const done = await createContest(league.id, other.event.id, 'Done', ContestStatus.COMPLETED);
      const at = new Date('2026-06-01T12:00:00.000Z');

      await asWriteRoute(() => repos().contests.recheckRemindersOfOpenContests(at));

      await expect(Promise.all([open, live, draft, done].map((contest) => nextReminderAtOf(contest.id))))
        .resolves.toEqual([at, at, null, null]);
    });
  });

  it('finds only the drafts past their first hours with a covered slot locking by the time asked and not locked yet, never other drafts (#1170, #3078)', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const soon = await createContest(league.id, [event.id, later.event.id], 'Soon', ContestStatus.DRAFT);
    const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
    await getPrisma().contest.updateMany({
      where: { id: { in: [soon.id, open.id] } },
      data: { createdAt: new Date('2026-06-01T00:00:00.000Z') },
    });
    const young = await createContest(league.id, event.id, 'Young', ContestStatus.DRAFT);
    await getPrisma().contest.update({ where: { id: young.id }, data: { createdAt: new Date('2026-06-03T00:00:00.000Z') } });
    // Left unopened past an event that has since finished.
    const finishedEvent = await createLaterEvent(suffix, new Date('2026-05-01T12:00:00.000Z'));
    await getPrisma().sportEvent.update({ where: { id: finishedEvent.event.id }, data: { status: 'COMPLETED' } });
    const abandoned = await createContest(league.id, finishedEvent.event.id, 'Abandoned', ContestStatus.DRAFT);
    await getPrisma().contest.update({ where: { id: abandoned.id }, data: { createdAt: new Date('2026-04-01T00:00:00.000Z') } });

    const drafts = await repos().contests.findDraftsLockingBy({
      locksAfter: new Date('2026-06-03T00:00:00.000Z'),
      locksBy: new Date('2026-06-05T00:00:00.000Z'),
      createdBy: new Date('2026-06-02T00:00:00.000Z'),
    });

    expect(drafts.filter((contest) => contest.leagueId === league.id).map((contest) => contest.id)).toEqual([soon.id]);
  });

  it('finds one league\'s drafts locking by the time asked, oldest first, as the every-league read does, never its other contests and never another league\'s (#2850)', async () => {
    const { league, event } = await createLeagueAndEvent();
    const other = await createLeagueAndEvent();
    const mine = await createContest(league.id, event.id, 'Mine', ContestStatus.DRAFT);
    const theirs = await createContest(other.league.id, event.id, 'Theirs', ContestStatus.DRAFT);
    await getPrisma().contest.updateMany({ where: { id: { in: [mine.id, theirs.id] } }, data: { createdAt: new Date('2026-06-01T01:00:00.000Z') } });
    // Created earlier though stored later, so it is read first.
    const mineEarlier = await createContest(league.id, event.id, 'Mine, created earlier', ContestStatus.DRAFT);
    await getPrisma().contest.update({ where: { id: mineEarlier.id }, data: { createdAt: new Date('2026-06-01T00:00:00.000Z') } });
    // And the higher id, so only its creation time puts it first.
    const [lowerId, higherId] = [randomUUID(), randomUUID()].sort((left, right) => left.localeCompare(right));
    await getPrisma().$executeRaw`UPDATE contests SET id = ${lowerId}::uuid WHERE id = ${mine.id}::uuid`;
    await getPrisma().$executeRaw`UPDATE contests SET id = ${higherId}::uuid WHERE id = ${mineEarlier.id}::uuid`;
    // The league's own contests that are not drafts locking by the time: one open, one too young.
    const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
    await getPrisma().contest.update({ where: { id: open.id }, data: { createdAt: new Date('2026-06-01T00:00:00.000Z') } });
    await createContest(league.id, event.id, 'Young', ContestStatus.DRAFT);
    const query = {
      locksAfter: new Date('2026-06-03T00:00:00.000Z'),
      locksBy: new Date('2026-06-05T00:00:00.000Z'),
      createdBy: new Date('2026-06-02T00:00:00.000Z'),
    };

    const drafts = await repos().contests.findLeagueDraftsLockingBy(league.id, query);

    expect(drafts.map((contest) => contest.id)).toEqual([higherId, lowerId]);
    expect((await repos().contests.findDraftsLockingBy(query)).map((contest) => contest.id).filter((id) => id === lowerId || id === higherId)).toEqual([higherId, lowerId]);
  });

  it('finds one league\'s contests on any of the events, each once, oldest first, and never another league\'s (#2850)', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const other = await createLeagueAndEvent();
    const first = await createContest(league.id, event.id, 'First', ContestStatus.OPEN);
    const both = await createContest(league.id, [event.id, later.event.id], 'Both', ContestStatus.DRAFT);
    await createContest(other.league.id, event.id, 'Theirs', ContestStatus.OPEN);
    await createContest(league.id, other.event.id, 'Elsewhere', ContestStatus.OPEN);

    const contests = await repos().contests.findLeagueContestsOnSportEvents(league.id, [event.id, later.event.id]);

    expect(contests.map((contest) => contest.id)).toEqual([first.id, both.id]);
    await expect(repos().contests.findLeagueContestsOnSportEvents(league.id, [])).resolves.toEqual([]);
  });

  it('finds a draft on a synced slot whose lock falls in the window, whatever the feed says of its status or its event, and not one past its lock, cancelled or locking later (#3010, #3078)', async () => {
    const prisma = getPrisma();
    const { league, suffix } = await createLeagueAndEvent();
    const { user: rootAdmin } = await createTestUser({ isRootAdmin: true });
    // Every event started a month before the window and is under way: a draft is read by its own
    // slot's posted start, never its event's.
    const eventIds: string[] = [];
    for (const n of [0, 1, 2, 3, 4]) eventIds.push((await createLaterEvent(`${suffix}-${String(n)}`, new Date('2026-05-01T12:00:00.000Z'))).event.id);
    await prisma.sportEvent.updateMany({ where: { id: { in: eventIds } }, data: { status: 'IN_PROGRESS' } });
    const [due, earlyFeed, started, cancelled, later] = [
      await createContest(league.id, eventIds[0] ?? '', 'Due', ContestStatus.DRAFT),
      await createContest(league.id, eventIds[1] ?? '', 'Early feed', ContestStatus.DRAFT),
      await createContest(league.id, eventIds[2] ?? '', 'Started', ContestStatus.DRAFT),
      await createContest(league.id, eventIds[3] ?? '', 'Cancelled', ContestStatus.DRAFT),
      await createContest(league.id, eventIds[4] ?? '', 'Later', ContestStatus.DRAFT),
    ];
    // Each slot as the sync dates it and as the feed, or a root admin, leaves its status.
    const syncSlotOf = async (contestId: string, startsAt: Date, status: SeasonSlotStatus) => {
      const rows = await prisma.contestSeasonSlot.findMany({ where: { contestId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      const slotIds = rows.map((row) => row.sportLeagueSeasonCompetitionSlotId);
      for (const slotId of slotIds) await dateSyncedSlot(prisma, slotId, { startsAt, endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000) });
      await setSlotStatusByHand(prisma, slotIds, status, rootAdmin.id);
    };
    await syncSlotOf(due.id, new Date('2026-06-04T20:00:00.000Z'), SeasonSlotStatus.SCHEDULED);
    // The feed calls it under way before its lock: it has not locked, so its draft is still due a notice.
    await syncSlotOf(earlyFeed.id, new Date('2026-06-04T10:00:00.000Z'), SeasonSlotStatus.IN_PROGRESS);
    // Past its lock with the feed silent: locked.
    await syncSlotOf(started.id, new Date('2026-06-02T20:00:00.000Z'), SeasonSlotStatus.SCHEDULED);
    await syncSlotOf(cancelled.id, new Date('2026-06-04T12:00:00.000Z'), SeasonSlotStatus.CANCELLED);
    await syncSlotOf(later.id, new Date('2026-06-06T12:00:00.000Z'), SeasonSlotStatus.SCHEDULED);
    // Each slot's lock follows its start, as the lock-time step of the sync's write moves it.
    await refreshEventLocks(eventIds);
    await prisma.contest.updateMany({ where: { id: { in: [due, earlyFeed, started, cancelled, later].map((contest) => contest.id) } }, data: { createdAt: new Date('2026-06-01T00:00:00.000Z') } });

    const drafts = await repos().contests.findDraftsLockingBy({
      locksAfter: new Date('2026-06-03T00:00:00.000Z'),
      locksBy: new Date('2026-06-05T00:00:00.000Z'),
      createdBy: new Date('2026-06-02T00:00:00.000Z'),
    });
    const notYet = await repos().contests.findDraftsLockingBy({
      locksAfter: new Date('2026-06-03T00:00:00.000Z'),
      locksBy: new Date('2026-06-04T00:00:00.000Z'),
      createdBy: new Date('2026-06-02T00:00:00.000Z'),
    });

    expect(new Set(drafts.filter((contest) => contest.leagueId === league.id).map((contest) => contest.id))).toEqual(new Set([due.id, earlyFeed.id]));
    expect(notYet.filter((contest) => contest.leagueId === league.id)).toEqual([]);
  });

  it("finds only the league's own contests open for entries, oldest first, by id and name", async () => {
    const { league, event } = await createLeagueAndEvent();
    const other = await createLeagueAndEvent();
    const first = await createContest(league.id, event.id, 'First Open', ContestStatus.OPEN);
    await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
    await createContest(league.id, event.id, 'Live', ContestStatus.ACTIVE);
    const second = await createContest(league.id, event.id, 'Second Open', ContestStatus.OPEN);
    await createContest(other.league.id, other.event.id, 'Elsewhere', ContestStatus.OPEN);

    await expect(repos().contests.findOpenByLeague(league.id)).resolves.toEqual([
      { id: first.id, name: 'First Open' },
      { id: second.id, name: 'Second Open' },
    ]);
  });

  it("lists a league's current contests newest first, leaving out finished ones and drafts with an event already started (#1161)", async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const other = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    // Between the first event's start (June 4) and the later one's (July 16).
    const now = new Date('2026-06-10T12:00:00.000Z');
    const live = await createContest(league.id, event.id, 'Live', ContestStatus.ACTIVE);
    await createContest(league.id, event.id, 'Finished', ContestStatus.COMPLETED);
    await createContest(league.id, event.id, 'Stale Draft', ContestStatus.DRAFT);
    // One event under way already: it can no longer open, and the started event cannot be removed.
    await createContest(league.id, [event.id, later.event.id], 'Partly Started Draft', ContestStatus.DRAFT);
    const upcomingDraft = await createContest(league.id, later.event.id, 'Draft On An Event To Come', ContestStatus.DRAFT);
    const emptyDraft = await createContest(league.id, [], 'Draft With No Event', ContestStatus.DRAFT);
    const open = await createContest(league.id, later.event.id, 'Open', ContestStatus.OPEN);
    await createContest(other.league.id, other.event.id, 'Elsewhere', ContestStatus.OPEN);

    const current = await repos().contests.findCurrentByLeague(league.id, now);

    expect(current.map((contest) => contest.id)).toEqual([open.id, emptyDraft.id, upcomingDraft.id, live.id]);
  });

  /** Three drafts on the event: a bracket, and squares with no game and with one. */
  async function createLateCutoffDrafts(leagueId: string, eventId: string) {
    const prisma = getPrisma();
    const bracket = async (name: string) => {
      const contest = await createContestRow(getPrisma(), repos().contests, {
        leagueId, sportEventIds: [eventId], name,
        status: ContestStatus.DRAFT, contestType: ContestType.BRACKET,
      });
      await prisma.contestConfiguration.create({
        data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.BRACKET })},
      });
      return contest;
    };
    const squares = (name: string, squaresGameId?: string) => createContestRow(getPrisma(), repos().contests, {
      leagueId, sportEventIds: [eventId], name,
      status: ContestStatus.DRAFT, contestType: ContestType.SQUARES,
      ...(squaresGameId !== undefined && { squaresGameId }),
    });
    // The event's one round, and a game in it as the feed writes one (its Game 1 with it).
    await createEventRounds(prisma, eventId, 1);
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: eventId, roundNumber: 1 } } });
    const game = await createMatchRow(prisma, { sportEventId: eventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: false });
    const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 } });
    return {
      bracket: await bracket('Full Bracket'),
      noGame: await squares('Squares With No Game'),
      withGame: await squares('Late Game Squares', gameOne.id),
    };
  }

  it('keeps a draft closing after its event starts, squares with its game, and leaves out a bracket and squares with no game once the event has started (#1217)', async () => {
    const { league, event } = await createLeagueAndEvent();
    // The event started June 4 and is still under way.
    const now = new Date('2026-06-05T12:00:00.000Z');
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'IN_PROGRESS' } });
    const drafts = await createLateCutoffDrafts(league.id, event.id);

    const current = await repos().contests.findCurrentByLeague(league.id, now);

    expect(current.map((contest) => contest.id)).toEqual([drafts.withGame.id]);
  });

  it('keeps every draft on a synced slot the feed calls under way before its posted start, and leaves out the bracket and squares with no game once that start passes (#1217, #3010)', async () => {
    const { league, event } = await createLeagueAndEvent();
    // Before the slot's June 4 posted start, the feed already calls the slot, and the event, under way.
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'IN_PROGRESS' } });
    const drafts = await createLateCutoffDrafts(league.id, event.id);
    // The slot keeps its June 4 posted start, the sync's: a slot starts, and its picks lock, by it alone (#3010).
    const { user: rootAdmin } = await createTestUser({ isRootAdmin: true });
    await setEventSlotsStatusByHand(getPrisma(), event.id, SeasonSlotStatus.IN_PROGRESS, rootAdmin.id);

    const before = await repos().contests.findCurrentByLeague(league.id, new Date('2026-06-01T12:00:00.000Z'));
    const after = await repos().contests.findCurrentByLeague(league.id, new Date('2026-06-04T13:00:00.000Z'));

    expect(new Set(before.map((contest) => contest.id))).toEqual(new Set([drafts.bracket.id, drafts.noGame.id, drafts.withGame.id]));
    expect(after.map((contest) => contest.id)).toEqual([drafts.withGame.id]);
  });

  it('keeps a draft on an event under way whose covered slot is still to lock: its window is that slot\'s (#2013, #3078)', async () => {
    const { league, event } = await createLeagueAndEvent();
    const now = new Date('2026-06-05T12:00:00.000Z');
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'IN_PROGRESS' } });
    const draft = await createContest(league.id, event.id, 'Draft On A Later Slot', ContestStatus.DRAFT);
    // A covered slot the sync dates after now, still to start on an event under way; its lock
    // follows its start, as the lock-time step of the sync's write moves it (#3078).
    const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await dateSyncedSlot(getPrisma(), sportLeagueSeasonCompetitionSlotId, { startsAt: new Date('2026-06-06T12:00:00.000Z'), endsAt: new Date('2026-06-07T12:00:00.000Z') });

    expect((await repos().contests.findCurrentByLeague(league.id, now)).map((contest) => contest.id)).toContain(draft.id);
    expect((await repos().contests.findCurrentByLeague(league.id, new Date('2026-06-06T13:00:00.000Z'))).map((contest) => contest.id)).not.toContain(draft.id);
  });

  it('keeps a draft on an event under way whose covered slot is cancelled though its lock passed, and leaves it out on a slot still scheduled past its lock, a test slot locking the same way (#2013, #3078)', async () => {
    const prisma = getPrisma();
    const { league, event, suffix } = await createLeagueAndEvent();
    const now = new Date('2026-06-05T12:00:00.000Z');
    const { user: rootAdmin } = await createTestUser({ isRootAdmin: true });
    const currentIds = async () => (await repos().contests.findCurrentByLeague(league.id, now)).map((contest) => contest.id);
    // Each event started June 4, a day before now, its slot's lock passed, and is under way.
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'IN_PROGRESS' } });
    const cancelledDraft = await createContest(league.id, event.id, 'Draft On A Cancelled Round', ContestStatus.DRAFT);
    // A cancelled slot never starts, whatever its lock: a root admin calls it off.
    await setEventSlotsStatusByHand(prisma, event.id, SeasonSlotStatus.CANCELLED, rootAdmin.id);
    expect(await currentIds()).toContain(cancelledDraft.id);

    // A root admin's test slot, still scheduled, locks by its start the same way.
    const onTestSlot = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear: 2026 })), name: `Contest Repo Test Slot Open ${suffix}`, status: 'IN_PROGRESS', isTestData: true, slots: [{ startsAt: new Date('2026-06-04T12:00:00.000Z'), endsAt: new Date('2026-06-07T12:00:00.000Z') }] });
    const scheduledDraft = await createContest(league.id, onTestSlot.id, 'Draft On A Test Slot', ContestStatus.DRAFT);
    expect(await currentIds()).not.toContain(scheduledDraft.id);
  });

  it('leaves out every draft with an event finished or cancelled, even squares with its game, or a draft whose event has not started (#1217)', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const prisma = getPrisma();
    const now = new Date('2026-06-10T12:00:00.000Z');
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'COMPLETED' } });
    await createLateCutoffDrafts(league.id, event.id);
    const called = await createLaterEvent(suffix);
    await prisma.sportEvent.update({ where: { id: called.event.id }, data: { status: 'CANCELLED' } });
    await createContest(league.id, called.event.id, 'Draft On A Cancelled Event', ContestStatus.DRAFT);
    const upcoming = await createLaterEvent(suffix);
    const kept = await createContest(league.id, upcoming.event.id, 'Draft On An Event To Come', ContestStatus.DRAFT);

    const current = await repos().contests.findCurrentByLeague(league.id, now);

    expect(current.map((contest) => contest.id)).toEqual([kept.id]);
  });

  /** The SQL of a read's own SELECT statements. */
  async function selectsOf<Result>(read: () => Promise<Result>): Promise<{ result: Result; sql: string[] }> {
    const { result, statements } = await recordStatements(read);
    return { result, sql: statements.map(({ sql }) => sql).filter((sql) => sql.startsWith('SELECT "')) };
  }

  it("lists a league's current contests with each Season slot read once, by id in one statement, however many of the contests cover it, and in play order whatever order its slots were stored in (#4146)", async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const now = new Date('2026-06-01T12:00:00.000Z');
    for (const name of ['First', 'Second', 'Third']) await createContest(league.id, [event.id, later.event.id], name, ContestStatus.OPEN);
    await storeSlotsLatestFirst({ leagueId: league.id });

    const { result, statements } = await recordStatements(() => repos().contests.findCurrentByLeague(league.id, now));

    expect(result.map(({ sportEventIds }) => sportEventIds)).toEqual([1, 2, 3].map(() => [event.id, later.event.id]));
    const slotReads = statementsOn(statements, StatementVerb.SELECT, 'sport_league_season_competition_slots');
    const slotIds = new Set(result.flatMap(({ coveredSlots }) => coveredSlots.map(({ seasonSlotId }) => seasonSlotId)));
    expect(slotReads).toHaveLength(1);
    const asked = statementParams(expectDefined(slotReads.at(0))).filter((param) => typeof param === 'string');
    expect(asked.sort()).toEqual([...slotIds].sort());
    // Which slots a contest covers is read as ids alone.
    const links = statementsOn(statements, StatementVerb.SELECT, 'contest_season_slots');
    expect(links).toHaveLength(1);
    expect(expectDefined(links.at(0)).sql).not.toContain('counted_game_count');
  });

  it("lists only a league's open contests with their entry windows, reading no slot definition, Season or configuration (#3978)", async () => {
    const { league, event } = await createLeagueAndEvent();
    const elsewhere = await createLeagueAndEvent();
    const open = await createContest(league.id, event.id, 'Open', ContestStatus.OPEN);
    await createContest(league.id, event.id, 'Draft', ContestStatus.DRAFT);
    await createContest(league.id, event.id, 'Live', ContestStatus.ACTIVE);
    await createContest(league.id, event.id, 'Finished', ContestStatus.COMPLETED);
    await createContest(elsewhere.league.id, elsewhere.event.id, 'Elsewhere', ContestStatus.OPEN);
    const whole = expectDefined(await repos().contests.findWithDrawById(open.id));

    const { result, sql } = await selectsOf(() => repos().contests.findOpenWindowsByLeague(league.id));

    expect(result).toEqual([{
      id: open.id, name: 'Open', status: ContestStatus.OPEN, typeDefinition: whole.typeDefinition,
      leagueStatus: whole.leagueStatus, drawnAt: undefined, squaresGame: undefined, sportEventIds: [event.id],
      coveredSlots: whole.coveredSlots.map(({ seasonSlotId, sportEventId, status, locksAt }) => ({ seasonSlotId, sportEventId, status, locksAt })),
    }]);
    expect(sql.join()).not.toMatch(/"sport_league_competition_slots"|"sport_league_seasons"|"contest_configurations"/);
  });

  it('gives an open squares contest its game and its digits\' draw time in its entry window (#3978)', async () => {
    const { league, event } = await createLeagueAndEvent();
    const { withGame } = await createLateCutoffDrafts(league.id, event.id);
    await getPrisma().contest.update({ where: { id: withGame.id }, data: { status: ContestStatus.OPEN, openedAt: new Date('2026-05-01T12:00:00.000Z') } });
    const drawnAt = new Date('2026-05-02T12:00:00.000Z');
    await getPrisma().contestSquaresDraw.create({ data: { contestId: withGame.id, seed: 'window', rowDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], drawnAt } });

    const [window] = await repos().contests.findOpenWindowsByLeague(league.id);

    expect(window).toEqual(expect.objectContaining({ id: withGame.id, drawnAt, squaresGame: withGame.squaresGame }));
  });

  it("lists only the open and live contests a team has an entry in, newest first and once each, each as its pick windows read it, reading no entry's name, pick or Season (#3978, #3980)", async () => {
    const { league, event, squads } = await createLeagueAndEvent();
    const [mine, theirs] = [expectDefined(squads[0]), expectDefined(squads[1])];
    const inContest = async (name: string, status: ContestStatus, squadId: string) => {
      const contest = await createContest(league.id, event.id, name, status);
      await createEntry(contest.id, squadId, 1, name);
      return contest;
    };
    const open = await inContest('Open', ContestStatus.OPEN, mine.id);
    await createEntry(open.id, mine.id, 2, 'Second');
    const live = await inContest('Live', ContestStatus.ACTIVE, mine.id);
    await inContest('Finished', ContestStatus.COMPLETED, mine.id);
    await inContest('Theirs', ContestStatus.OPEN, theirs.id);
    await createContest(league.id, event.id, 'Not Entered', ContestStatus.OPEN);

    const { result, sql } = await selectsOf(() => repos().contests.findCurrentEnteredBySquad(mine.id));

    expect(result.map((contest) => contest.id)).toEqual([live.id, open.id]);
    expect(result[1]).toEqual(await repos().contests.findWithDrawById(open.id));
    expect(sql.join()).not.toMatch(/"contest_entries"\."name"|"contest_entry_picks"|"sport_league_seasons"/);
  });

  it('transitions a contest only from the given statuses: the second run changes nothing and says so', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'To Start', ContestStatus.OPEN);
    const start = { from: [ContestStatus.OPEN], to: ContestStatus.ACTIVE };

    await asWriteRoute(() => expect(repos().contests.moveStatus([contest.id], start)).resolves.toEqual([contest.id]));
    await expect(repos().contests.moveStatus([contest.id], start)).resolves.toEqual([]);
    const started = await repos().contests.findWithDrawById(contest.id);
    expect(started).toEqual(expect.objectContaining({ status: ContestStatus.ACTIVE, endsAt: undefined }));

    const endsAt = new Date('2026-06-07T22:00:00.000Z');
    await expect(repos().contests.moveStatus([contest.id], {
      from: [ContestStatus.ACTIVE], to: ContestStatus.COMPLETED, endsAt,
    })).resolves.toEqual([contest.id]);
    const completed = await repos().contests.findWithDrawById(contest.id);
    expect(completed).toEqual(expect.objectContaining({ status: ContestStatus.COMPLETED, endsAt }));
  });

  it('saves the slot a contest ended early on with its move to COMPLETED, reads each covered slot after it as after the end, and refuses an end on a contest not completed or on another contest\'s slot (#4625)', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, later.event.id], 'Ended Early');
    const other = await createContest(league.id, event.id, 'Other');
    const slotsRead = async (id: string) => expectDefined(await repos().contests.findWithCoverageById(id)).coveredSlots;
    const [first, second] = (await slotsRead(contest.id)).map((slot) => slot.contestSeasonSlotId);
    const open = await createContest(league.id, event.id, 'Still open', ContestStatus.OPEN);
    const openSlot = expectDefined((await slotsRead(open.id)).at(0)).contestSeasonSlotId;
    const completeOn = (id: string, endedEarlyOnContestSeasonSlotId: string | undefined) =>
      asWriteRoute(() => repos().contests.moveStatus([id], { from: [ContestStatus.ACTIVE], to: ContestStatus.COMPLETED, endedEarlyOnContestSeasonSlotId }));

    await expect(asWriteRoute(() => repos().contests.moveStatus([open.id], { from: [ContestStatus.OPEN], to: ContestStatus.ACTIVE, endedEarlyOnContestSeasonSlotId: openSlot }))).rejects.toThrow('contests_ended_early_on_status_check');
    await expect(completeOn(other.id, first)).rejects.toThrow('contests_ended_early_on_fkey');
    expect((await slotsRead(contest.id)).map((slot) => slot.isAfterEnd)).toEqual([false, false]);

    await expect(completeOn(contest.id, first)).resolves.toEqual([contest.id]);
    expect((await slotsRead(contest.id)).map((slot) => [slot.contestSeasonSlotId, slot.isAfterEnd])).toEqual([[first, false], [second, true]]);
  });

  it('[leaves-others] moves only the contests named, leaving another contest in the same status as it was', async () => {
    const { league, event } = await createLeagueAndEvent();
    const named = await createContest(league.id, event.id, 'Named', ContestStatus.OPEN);
    const other = await createContest(league.id, event.id, 'Not named', ContestStatus.OPEN);

    await asWriteRoute(() => expect(repos().contests.moveStatus([named.id], { from: [ContestStatus.OPEN], to: ContestStatus.ACTIVE })).resolves.toEqual([named.id]));

    await expect(repos().contests.findRowById(named.id)).resolves.toEqual(expect.objectContaining({ status: ContestStatus.ACTIVE }));
    await expect(repos().contests.findRowById(other.id)).resolves.toEqual(expect.objectContaining({ status: ContestStatus.OPEN, updatedAt: other.updatedAt }));
  });

  it('transitions several contests in one write, only those still in the given statuses, and answers the ids it moved', async () => {
    const { league, event } = await createLeagueAndEvent();
    const first = await createContest(league.id, event.id, 'First to start', ContestStatus.OPEN);
    const second = await createContest(league.id, event.id, 'Second to start', ContestStatus.OPEN);
    const live = await createContest(league.id, event.id, 'Already live', ContestStatus.ACTIVE);
    const start = { from: [ContestStatus.OPEN], to: ContestStatus.ACTIVE };

    const moved = await asWriteRoute(() => repos().contests.moveStatus([first.id, second.id, live.id], start));

    expect([...moved].sort()).toEqual([first.id, second.id].sort());
    await expect(repos().contests.moveStatus([first.id, second.id], start)).resolves.toEqual([]);
    await expect(repos().contests.moveStatus([], start)).resolves.toEqual([]);
    for (const id of [first.id, second.id]) {
      await expect(repos().contests.findRowById(id)).resolves.toEqual(expect.objectContaining({ status: ContestStatus.ACTIVE }));
    }
  });

  it('writes the jobs a move asks for in its transaction, for the contests it moved only, and none on a move that changes nothing', async () => {
    const { league, event } = await createLeagueAndEvent();
    const open = await createContest(league.id, event.id, 'Starts now', ContestStatus.OPEN);
    const live = await createContest(league.id, event.id, 'Already live', ContestStatus.ACTIVE);
    const queue = integrationBackgroundJobs().queue;
    const asked: string[][] = [];
    const start = {
      from: [ContestStatus.OPEN],
      to: ContestStatus.ACTIVE,
      jobs: (contestIds: readonly string[]) => {
        asked.push([...contestIds]);
        return asTestLaidJob(() => contestIds.map((contestId) => contestStartedEmailsJob(queue, contestId, event.id)));
      },
    };

    await expect(repos().contests.moveStatus([open.id, live.id], start)).resolves.toEqual([open.id]);
    await expect(repos().contests.moveStatus([open.id], start)).resolves.toEqual([]);

    expect(asked).toEqual([[open.id]]);
    await expect(getPrisma().backgroundJob.findMany({ select: { type: true, payload: true, dedupeKey: true, status: true } })).resolves.toEqual([{
      type: 'CONTEST_STARTED_EMAILS',
      payload: { contestId: open.id, sportEventId: event.id },
      dedupeKey: `CONTEST_STARTED_EMAILS:${open.id}`,
      status: 'QUEUED',
    }]);
  });

  it('leaves the contest unmoved when the jobs its move asks for cannot be written, so no move ever loses its job', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Rolled back', ContestStatus.ACTIVE);

    await expect(repos().contests.moveStatus([contest.id], {
      from: [ContestStatus.ACTIVE],
      to: ContestStatus.COMPLETED,
      endsAt: new Date('2026-06-07T22:00:00.000Z'),
      jobs: () => { throw new Error('job not built'); },
    })).rejects.toThrow('job not built');

    await expect(repos().contests.findRowById(contest.id)).resolves.toEqual(expect.objectContaining({ status: ContestStatus.ACTIVE, endsAt: undefined }));
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(0);
  });

  it('[leaves-others] delete deletes a DRAFT contest whose configuration carries a scoring rule and a prize definition, with everything under it (deleteContestConfigurations), leaving another contest\'s configuration, entry and pick', async () => {
    // Before #247 the delete left the configuration's rules and prizes in place, so the
    // configuration's own delete failed on their foreign keys. #246's backfill gave every golf
    // configuration a rule, which made that every DRAFT golf contest.
    const prisma = getPrisma();
    const { league, squads, event, field } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Draft With Rules', ContestStatus.DRAFT);
    const configuration = await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), rulesConfigurationId: await templateRulesConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
      },
    });
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Entry' },
    });
    await prisma.contestEntryPick.create({
      data: { entryId: entry.id, sportEventParticipantId: field[0].id },
    });
    await repos().standings.upsertMany(contest.id, [{
      contestId: contest.id,
      contestEntryId: entry.id,
      position: 1,
      displayPosition: '1',
      scoredPickCount: 1, correctPickCount: null, survivor: null, bracket: null,
      asOf: null,
      settledAt: new Date(),
      totalScore: -3,
    }]);

    const neighbour = await createContest(league.id, event.id, 'Neighbour', ContestStatus.DRAFT);
    const neighbourConfiguration = await prisma.contestConfiguration.create({
      data: { scoringConfigurationId: await newScoringConfigurationId(prisma), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }), contestId: neighbour.id, templateId: await contestTemplateId(prisma, neighbour.id) },
    });
    const neighbourEntry = await prisma.contestEntry.create({ data: { contestId: neighbour.id, squadId: squads[1].id, entryNumber: 1, name: 'Neighbour' } });
    await prisma.contestEntryPick.create({ data: { entryId: neighbourEntry.id, sportEventParticipantId: field[0].id } });

    await repos().contests.delete(contest.id);

    await expect(repos().contests.findRowById(neighbour.id)).resolves.not.toBeNull();
    await expect(Promise.all([
      prisma.contestConfiguration.count({ where: { id: neighbourConfiguration.id } }),
      prisma.contestScoringConfiguration.count({ where: { id: neighbourConfiguration.scoringConfigurationId } }),
      prisma.contestRulesConfiguration.count({ where: { id: neighbourConfiguration.rulesConfigurationId } }),
      prisma.contestEntry.count({ where: { contestId: neighbour.id } }),
      prisma.contestEntryPick.count({ where: { entryId: neighbourEntry.id } }),
    ])).resolves.toEqual([1, 1, 1, 1, 1]);
    await expect(repos().contests.findRowById(contest.id)).resolves.toBeNull();
    const remaining = await Promise.all([
      prisma.contestConfiguration.count({ where: { id: configuration.id } }),
      prisma.contestScoringConfiguration.count({ where: { id: configuration.scoringConfigurationId } }),
      prisma.contestEntry.count({ where: { contestId: contest.id } }),
      prisma.contestEntryPick.count({ where: { entryId: entry.id } }),
      prisma.contestEntryStanding.count({ where: { contestId: contest.id } }),
    ]);
    expect(remaining).toEqual([0, 0, 0, 0, 0]);
  });

  it('creates a contest covering several events\' slots, reads its events back in play order, and finds it from each of its events', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);

    const created = await createContest(league.id, [event.id, later.event.id], 'Two Majors');

    expect(created.sportEventIds).toEqual([event.id, later.event.id]);
    expect(created.coveredSeasonSlotIds).toEqual((await coverageOfEvents(getPrisma(), [event.id, later.event.id])).seasonSlotIds);
    expect((await repos().contests.findBySportEvent(event.id, [created.status])).map((contest) => contest.id)).toEqual([created.id]);
    expect((await repos().contests.findBySportEvent(later.event.id, [created.status])).map((contest) => contest.id)).toEqual([created.id]);
  });

  it('adds an event\'s slot to a contest with a DRAFT status for it on every entry, reading its events back in play order', async () => {
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, event.id, 'Growing', ContestStatus.OPEN, ContestType.PICK_EM);
    // Change event reads the contest's preset (#3468), which production writes with every contest.
    await asWriteRoute(() => withFixtureConfiguration(getPrisma(), contest));
    const entry = await createEntry(contest.id, squads[0].id, 1, 'Grower');
    await submitEntryEvent(entry.id, event.id, new Date('2026-06-01T12:00:00.000Z'));

    await expect(repos().contests.replaceCoveredSlots(contest.id, contest.leagueId, (await coverageOfEvents(getPrisma(), [later.event.id, event.id])).seasonSlotIds, [ContestStatus.OPEN], new Date(), [])).resolves.toEqual({ status: 'replaced' });

    expect((await repos().contests.findWithCoverageById(contest.id))?.sportEventIds).toEqual([event.id, later.event.id]);
    const reread = expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id));
    expect(await byEvent(reread)).toEqual([
      [event.id, 'SUBMITTED'],
      [later.event.id, 'DRAFT'],
    ].sort(([left], [right]) => left.localeCompare(right)));
    // The contest's own last change moves with its coverage, so an open contest page reads it again (#4095).
    expect(expectDefined(await repos().contests.findRowById(contest.id)).updatedAt.getTime()).toBeGreaterThan(contest.updatedAt.getTime());
  });

  it('[leaves-others] replaceCoveredSlots removes an event\'s slot from a contest with each entry\'s status and picks in it, keeping the other event\'s, and leaves another contest on both events as it was', async () => {
    const prisma = getPrisma();
    const { league, squads, event, field, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, later.event.id], 'Shrinking', ContestStatus.OPEN, ContestType.PICK_EM);
    const neighbour = await createContest(league.id, [event.id, later.event.id], 'Neighbour', ContestStatus.OPEN, ContestType.PICK_EM);
    // Change event reads each contest's preset (#3468), which production writes with every contest.
    await asWriteRoute(() => withFixtureConfiguration(getPrisma(), contest));
    await withFixtureConfiguration(getPrisma(), neighbour);
    const entry = await createEntry(contest.id, squads[0].id, 1, 'Shrinker');
    const neighbourEntry = await createEntry(neighbour.id, squads[0].id, 1, 'Neighbour');
    await prisma.contestEntryPick.createMany({
      data: [
        { entryId: entry.id, sportEventParticipantId: field[0].id },
        { entryId: entry.id, sportEventParticipantId: later.field[0].id },
        { entryId: neighbourEntry.id, sportEventParticipantId: field[0].id },
        { entryId: neighbourEntry.id, sportEventParticipantId: later.field[0].id },
      ],
    });
    const neighbourBefore = await byEvent(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(neighbourEntry.id)));

    await expect(repos().contests.replaceCoveredSlots(contest.id, contest.leagueId, (await coverageOfEvents(prisma, [later.event.id])).seasonSlotIds, [ContestStatus.OPEN], new Date(), [])).resolves.toEqual({ status: 'replaced' });

    expect((await repos().contests.findWithCoverageById(contest.id))?.sportEventIds).toEqual([later.event.id]);
    const reread = expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id));
    expect(await byEvent(reread)).toEqual([[later.event.id, 'DRAFT']]);
    const picks = await repos().rosterPicks.findByEntriesWithParticipant([entry.id], [event.id, later.event.id]);
    expect(picks.map((pick) => [pick.sportEventParticipantId, pick.sportEventId])).toEqual([[later.field[0].id, later.event.id]]);
    expect((await repos().contests.findWithCoverageById(neighbour.id))?.sportEventIds).toEqual([event.id, later.event.id]);
    await expect(byEvent(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(neighbourEntry.id)))).resolves.toEqual(neighbourBefore);
    expect(await prisma.contestEntryPick.count({ where: { entryId: neighbourEntry.id } })).toBe(2);
  });

  it('leaves the coverage, entries and picks of a contest no longer in an allowed status as they were, answering false', async () => {
    const prisma = getPrisma();
    const { league, squads, event, field, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, event.id, 'Opened meanwhile', ContestStatus.OPEN);
    await asWriteRoute(() => withFixtureConfiguration(getPrisma(), contest));
    const entry = await createEntry(contest.id, squads[0].id, 1, 'Early bird');
    await prisma.contestEntryPick.create({ data: { entryId: entry.id, sportEventParticipantId: field[0].id } });

    await expect(repos().contests.replaceCoveredSlots(contest.id, contest.leagueId, (await coverageOfEvents(prisma, [later.event.id])).seasonSlotIds, [ContestStatus.DRAFT], new Date(), []))
      .resolves.toEqual({ status: 'notInStatus' });

    expect((await repos().contests.findWithCoverageById(contest.id))?.sportEventIds).toEqual([event.id]);
    expect((await repos().rosterPicks.findByEntriesWithParticipant([entry.id], [event.id, later.event.id])).map((pick) => pick.sportEventParticipantId)).toEqual([field[0].id]);
  });
});

/**
 * A 2026 event in a second sports league: a real one from the reference data. `remove` deletes it
 * with every contest on it.
 */
async function createSecondTourEvent(fixtureTourId: string, suffix: string) {
  const prisma = getPrisma();
  const secondTour = await prisma.sportLeague.findFirstOrThrow({ where: { id: { not: fixtureTourId } } });
  const event = await createSlottedEvent(prisma, { sportLeagueId: secondTour.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, secondTour.id, 2026), name: `Plan Cap Classic ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-08-04T12:00:00.000Z') }] });
  const remove = async () => {
    // A contest's own configuration restricts its delete: it goes first. A race's winner may be the
    // contest on this event, so the cleanup cannot assume it holds none.
    await prisma.contestConfiguration.deleteMany({ where: { contest: coversEventWhere(event.id) } });
    await prisma.contest.deleteMany({ where: coversEventWhere(event.id) });
    await prisma.sportEvent.delete({ where: { id: event.id } });
  };
  return { fixtureTourId, secondTourId: secondTour.id, event, remove };
}

/** A new draft contest covering `sportEventId`, as Create contest asks the port for one. */
async function draftOn(leagueId: string, sportEventId: string, name: string): Promise<ContestCreate> {
  const coverage = await coverageOfEvents(getPrisma(), [sportEventId]);
  const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  return {
    leagueId, ...coverage, name,
    contestType: ContestType.TIERED,
    // Written with the contest, all or none (#2626).
    configuration: {
      templateId: await fixtureTemplateId(getPrisma(), { sportLeagueId, contestType: ContestType.TIERED }),
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 },
      maxEntriesPerSquad: null,
      scoring: TEST_SCORING,
      tiebreaker: null,
    },
  };
}

describe('ContestRepository.findSportLeagueIdsByYear (#947)', () => {
  it('lists the different sports leagues of the league\'s contests of one championship year, and of every year at once by year, drafts included, and nothing from other years or leagues', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const other = await createLeagueAndEvent();
    const second = await createSecondTourEvent(event.sportLeagueId, suffix);
    try {
      await createContest(league.id, event.id, 'Fixture One');
      await createContest(league.id, event.id, 'Fixture Draft', ContestStatus.DRAFT);
      await createContest(league.id, second.event.id, 'Second Tour');
      const lastYear = await createSlottedEvent(getPrisma(), { ...(await freshEventEdition(getPrisma(), { championshipYear: 2025 })), name: `Last Year ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2025-06-04T12:00:00.000Z') }] });
      await createContestRow(getPrisma(), repos().contests, {
        leagueId: league.id, sportEventIds: [lastYear.id], name: 'Last Year',
        status: ContestStatus.COMPLETED, contestType: 'TIERED',
      });
      await createContest(other.league.id, second.event.id, 'Another League');

      expect((await repos().contests.findSportLeagueIdsByYear(league.id, 2026)).sort())
        .toEqual([second.fixtureTourId, second.secondTourId].sort());
      expect(await repos().contests.findSportLeagueIdsByYear(league.id, 2025)).toEqual([second.fixtureTourId]);
      expect(await repos().contests.findSportLeagueIdsByYear(other.league.id, 2025)).toEqual([]);
      // Every year at once, by year, as the Plan page counts each open year (#2021).
      const everyYear = await repos().contests.findSportLeagueIdsOfEveryYear(league.id);
      expect([...everyYear.keys()]).toEqual([2025, 2026]);
      expect([...(everyYear.get(2026) ?? [])].sort()).toEqual([second.fixtureTourId, second.secondTourId].sort());
      expect(everyYear.get(2025)).toEqual([second.fixtureTourId]);
    } finally {
      await second.remove();
    }
  });
});

describe('ContestRepository.hasAnyInLeague (#3997)', () => {
  it('answers true once the league has a contest, a Set up draft included, and false for a league with none, whatever another league holds', async () => {
    const [{ leagueId: drafting }, { leagueId: empty }] = [await seedLeagueRow(), await seedLeagueRow()];
    await seedContestRow(drafting, [await seedEventRow()], { status: ContestStatus.DRAFT });
    const { contests } = repos();

    expect(await Promise.all([contests.hasAnyInLeague(drafting), contests.hasAnyInLeague(empty)])).toEqual([true, false]);
  });
});

describe('ContestRepository.create and replaceCoveredSlots: one contest per format and preset on the same slots (#3460, #3468)', () => {
  const noLimit = { sportLeaguesPerYear: null } as const;
  // Before the fixture events lock, so every draft here can still open and counts as current.
  const beforeEvents = new Date('2026-05-01T00:00:00.000Z');

  it('refuses a second contest of the same type on the same slots with alreadyRunning naming the first, storing nothing, and makes one in another league', async () => {
    const { league, event } = await createLeagueAndEvent();
    const other = await createLeagueAndEvent();
    const first = await repos().contests.create(await draftOn(league.id, event.id, 'First'), noLimit, beforeEvents, []);
    if (first.status !== 'created') throw new Error('the first contest is made');

    const second = await repos().contests.create(await draftOn(league.id, event.id, 'Second'), noLimit, beforeEvents, []);

    expect(second).toMatchObject({ status: 'alreadyRunning', contest: { id: first.contest.id, name: 'First' } });
    expect(await getPrisma().contest.count({ where: { leagueId: league.id, name: 'Second' } })).toBe(0);
    expect((await repos().contests.create(await draftOn(other.league.id, event.id, 'Elsewhere'), noLimit, beforeEvents, [])).status).toBe('created');
  });

  it('lets only one of two contests racing for the same slots in, the other refused alreadyRunning', async () => {
    const { league, event } = await createLeagueAndEvent();
    const [one, two] = [await draftOn(league.id, event.id, 'Racer One'), await draftOn(league.id, event.id, 'Racer Two')];

    const results = await Promise.all([repos().contests.create(one, noLimit, beforeEvents, []), repos().contests.create(two, noLimit, beforeEvents, [])]);

    expect(results.map((result) => result.status).sort()).toEqual(['alreadyRunning', 'created']);
    expect(await getPrisma().contest.count({ where: { leagueId: league.id } })).toBe(1);
  });

  it('refuses moving a draft onto the slots of the league\'s other contest of its type with alreadyRunning, keeping its own slots, and moves it onto free ones', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const running = await repos().contests.create(await draftOn(league.id, later.event.id, 'Running Later'), noLimit, beforeEvents, []);
    const moving = await repos().contests.create(await draftOn(league.id, event.id, 'Moving'), noLimit, beforeEvents, []);
    if (running.status !== 'created' || moving.status !== 'created') throw new Error('both contests are made');
    const laterSlots = (await coverageOfEvents(getPrisma(), [later.event.id])).seasonSlotIds;

    await expect(repos().contests.replaceCoveredSlots(moving.contest.id, league.id, laterSlots, [ContestStatus.DRAFT], beforeEvents, []))
      .resolves.toMatchObject({ status: 'alreadyRunning', contest: { id: running.contest.id } });
    expect((await repos().contests.findWithCoverageById(moving.contest.id))?.sportEventIds).toEqual([event.id]);

    // Its own slots are not another contest's: it may be moved onto the slots it already has.
    await expect(repos().contests.replaceCoveredSlots(moving.contest.id, league.id, (await repos().contests.findWithCoverageById(moving.contest.id))?.coveredSeasonSlotIds ?? [], [ContestStatus.DRAFT], beforeEvents, []))
      .resolves.toEqual({ status: 'replaced' });
  });

  /** The same draft made from another seeded preset of its contest type (#3468). */
  async function otherPreset(draft: ContestCreate): Promise<ContestCreate> {
    const other = await getPrisma().contestConfigTemplate.findFirstOrThrow({
      where: { contestType: draft.contestType, id: { not: draft.configuration.templateId } },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    return { ...draft, configuration: { ...draft.configuration, templateId: other.id } };
  }

  it('refuses a second preset of the same type on the same slots with sameFormatRunning naming the first until it is confirmed, then makes it (#3468)', async () => {
    const { league, event } = await createLeagueAndEvent();
    const first = await repos().contests.create(await draftOn(league.id, event.id, 'Best Four'), noLimit, beforeEvents, []);
    if (first.status !== 'created') throw new Error('the first contest is made');
    const second = await otherPreset(await draftOn(league.id, event.id, 'All Count'));

    expect(await repos().contests.create(second, noLimit, beforeEvents, [])).toMatchObject({ status: 'sameFormatRunning', contests: [{ id: first.contest.id, name: 'Best Four' }] });
    expect(await getPrisma().contest.count({ where: { leagueId: league.id, name: 'All Count' } })).toBe(0);

    const confirmed = await repos().contests.create(second, noLimit, beforeEvents, [first.contest.id]);
    expect(confirmed.status).toBe('created');
    // Each preset is now running there: a third contest of either preset is refused outright.
    expect((await repos().contests.create(await otherPreset(await draftOn(league.id, event.id, 'All Count Again')), noLimit, beforeEvents, [first.contest.id])).status).toBe('alreadyRunning');
  });

  it('refuses moving a draft onto the slots of the league\'s contest of another preset of its type until it is confirmed (#3468)', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const running = await repos().contests.create(await draftOn(league.id, later.event.id, 'Running Later'), noLimit, beforeEvents, []);
    const moving = await repos().contests.create(await otherPreset(await draftOn(league.id, event.id, 'Moving')), noLimit, beforeEvents, []);
    if (running.status !== 'created' || moving.status !== 'created') throw new Error('both contests are made');
    const laterSlots = (await coverageOfEvents(getPrisma(), [later.event.id])).seasonSlotIds;

    await expect(repos().contests.replaceCoveredSlots(moving.contest.id, league.id, laterSlots, [ContestStatus.DRAFT], beforeEvents, []))
      .resolves.toMatchObject({ status: 'sameFormatRunning', contests: [{ id: running.contest.id }] });
    expect((await repos().contests.findWithCoverageById(moving.contest.id))?.sportEventIds).toEqual([event.id]);

    await expect(repos().contests.replaceCoveredSlots(moving.contest.id, league.id, laterSlots, [ContestStatus.DRAFT], beforeEvents, [running.contest.id]))
      .resolves.toEqual({ status: 'replaced' });
    expect((await repos().contests.findWithCoverageById(moving.contest.id))?.sportEventIds).toEqual([later.event.id]);
  });

  /** A draft made as Create contest makes one that keeps its template's own rules and scoring, with that template. */
  async function madeFromTemplate(name: string) {
    const { league, event } = await createLeagueAndEvent();
    const draft = await draftOn(league.id, event.id, name);
    const template = expectDefined(await integrationAdapters().contestSetups.findSetupById(draft.configuration.templateId), 'the template');
    const made = await repos().contests.create({ ...draft, configuration: { ...draft.configuration, rules: template.rules, scoring: template.scoring, tiebreaker: template.tiebreaker } }, noLimit, beforeEvents, []);
    if (made.status !== 'created') throw new Error('the contest is made');
    const ids = { rulesConfigurationId: true, scoringConfigurationId: true } as const;
    return {
      contestId: made.contest.id,
      template,
      contestRows: await getPrisma().contestConfiguration.findUniqueOrThrow({ where: { contestId: made.contest.id }, select: { id: true, ...ids } }),
      templateRows: await getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: template.id }, select: ids }),
    };
  }

  it('copies the template\'s rules and scoring into rows of the contest\'s own, so an edit of either side leaves the other as it was (#4044)', async () => {
    const { contestId, template, contestRows, templateRows } = await madeFromTemplate('Own Rows');
    const configurations = integrationAdapters().contestConfigurations;

    expect(contestRows.rulesConfigurationId).not.toBe(templateRows.rulesConfigurationId);
    expect(contestRows.scoringConfigurationId).not.toBe(templateRows.scoringConfigurationId);
    const copied = expectDefined(await configurations.findForEditByContest(contestId), 'the contest\'s configuration');
    expect({ rules: copied.rules, scoring: copied.scoring, tiebreaker: copied.tiebreaker }).toEqual({ rules: template.rules, scoring: template.scoring, tiebreaker: template.tiebreaker });

    const contestRules = { contestType: ContestType.TIERED, picksPerTier: 5, countedScores: 5 } as const;
    const contestScoring = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 17 } } as const;
    await asWriteRoute(() => configurations.editSettings(contestRows.id, { rules: contestRules, scoring: contestScoring, maxEntriesPerSquad: null }));
    await expect(integrationAdapters().contestSetups.findSetupById(template.id)).resolves.toMatchObject({ rules: template.rules, scoring: template.scoring });

    try {
      await asWriteRoute(() => integrationAdapters().contestSetups.editSetup(template.id, {
        rules: { contestType: ContestType.TIERED, picksPerTier: 4, countedScores: 4 },
        scoring: { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 16 } },
      }));
      await expect(configurations.findForEditByContest(contestId)).resolves.toMatchObject({ rules: contestRules, scoring: contestScoring });
    } finally {
      await asWriteRoute(() => integrationAdapters().contestSetups.editSetup(template.id, { rules: template.rules, scoring: template.scoring }));
    }
  });

  it('[leaves-others] deleting a contest takes its own rules and scoring rows and leaves its template\'s, and no row that nothing points at (#4044)', async () => {
    const before = await leftoverConfigurationRowIds(getPrisma());
    const { contestId, template, contestRows, templateRows } = await madeFromTemplate('Deleted With Its Rows');

    await repos().contests.delete(contestId);

    await expect(getPrisma().contestRulesConfiguration.count({ where: { id: contestRows.rulesConfigurationId } })).resolves.toBe(0);
    await expect(getPrisma().contestScoringConfiguration.count({ where: { id: contestRows.scoringConfigurationId } })).resolves.toBe(0);
    await expect(storedRulesOf(getPrisma(), templateRows.rulesConfigurationId)).resolves.toEqual(template.rules);
    await expect(leftoverConfigurationRowIds(getPrisma())).resolves.toEqual(before);
  });

  it('leaves no rules or scoring row behind when the contest they were written for cannot be stored (#4044)', async () => {
    const { league, event } = await createLeagueAndEvent();
    const draft = await draftOn(league.id, event.id, 'Never Stored');
    const before = await leftoverConfigurationRowIds(getPrisma());

    await expect(repos().contests.create({ ...draft, configuration: { ...draft.configuration, templateId: randomUUID() } }, noLimit, beforeEvents, [])).rejects.toThrow(/Foreign key constraint/);

    await expect(getPrisma().contest.count({ where: { leagueId: league.id } })).resolves.toBe(0);
    await expect(leftoverConfigurationRowIds(getPrisma())).resolves.toEqual(before);
  });

  it('reads each current contest of the league with the preset it was made from, as the one-contest-per-format rule reads it', async () => {
    const { league, event } = await createLeagueAndEvent();
    const draft = await draftOn(league.id, event.id, 'Preset Read');
    const made = await repos().contests.create(draft, noLimit, beforeEvents, []);
    if (made.status !== 'created') throw new Error('the contest is made');

    expect((await repos().contests.findRunningShapesByLeague(league.id, beforeEvents)).map((contest) => [contest.id, contest.templateId])).toEqual([[made.contest.id, draft.configuration.templateId]]);
  });
});

describe('ContestRepository sports leagues a year (#947)', () => {
  it('creates a season\'s contests in its one allowed sports league, and refuses one in another with sportsLeagueLimitReached, storing nothing', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const second = await createSecondTourEvent(event.sportLeagueId, suffix);
    const fixtureLimit = { sportLeaguesPerYear: 1, sportLeagueId: second.fixtureTourId };
    try {
      const first = await repos().contests.create(await draftOn(league.id, event.id, 'First'), fixtureLimit, new Date(), []);
      expect(first.status).toBe('created');

      const refused = await repos().contests.create(
        await draftOn(league.id, second.event.id, 'Over the cap'),
        { sportLeaguesPerYear: 1, sportLeagueId: second.secondTourId }, new Date(), [],
      );
      expect(refused).toEqual({ status: 'sportsLeagueLimitReached', sportLeaguesPerYear: 1, sportLeagueCount: 1 });
      expect(await getPrisma().contest.count({ where: { leagueId: league.id, name: 'Over the cap' } })).toBe(0);

      // The sports league the season already uses still takes contests: another of its events.
      const later = await createLaterEvent(suffix);
      expect((await repos().contests.create(await draftOn(league.id, later.event.id, 'Second'), fixtureLimit, new Date(), [])).status).toBe('created');
    } finally {
      await second.remove();
    }
  });

  it('lets only one of two contests racing for a season\'s last sports league in, the other refused sportsLeagueLimitReached', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const second = await createSecondTourEvent(event.sportLeagueId, suffix);
    try {
      const [one, two] = [await draftOn(league.id, event.id, 'Racer One'), await draftOn(league.id, second.event.id, 'Racer Two')];
      const results = await Promise.all([
        repos().contests.create(one, { sportLeaguesPerYear: 1, sportLeagueId: second.fixtureTourId }, new Date(), []),
        repos().contests.create(two, { sportLeaguesPerYear: 1, sportLeagueId: second.secondTourId }, new Date(), []),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual(['created', 'sportsLeagueLimitReached']);
      expect(await repos().contests.findSportLeagueIdsByYear(league.id, 2026)).toHaveLength(1);
    } finally {
      await second.remove();
    }
  });
});

describe('ContestConfigurationRepository', () => {
  it('reads stored rules back typed by contest type, dropping keys the rules do not define, a copied salary cap among them', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Budget rules', ContestStatus.DRAFT);
    await getPrisma().contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(getPrisma(), await contestTemplateId(getPrisma(), contest.id)),
        contestId: contest.id,
        templateId: await contestTemplateId(getPrisma(), contest.id),
        rulesConfigurationId: await newRulesConfigurationId(getPrisma(), {
          contestType: ContestType.BUDGET_PICK,
          rosterSize: 6,
          countedScores: 4,
        }),
      },
    });

    const rules = await asWriteRouteCalls(integrationAdapters().contestConfigurations).findRulesByContest(contest.id);

    expect(rules).toEqual({
      contestType: ContestType.BUDGET_PICK,
      rosterSize: 6,
      countedScores: 4,
    });
  });

  it('reads several contests\' rules in one read, leaving out a contest with none and contests not asked for', async () => {
    const { league, event } = await createLeagueAndEvent();
    const tiered = await createContest(league.id, event.id, 'Tiered rules', ContestStatus.OPEN);
    const pickEm = await createContest(league.id, event.id, 'Pick\'em rules', ContestStatus.OPEN);
    const noRules = await createContest(league.id, event.id, 'No rules', ContestStatus.OPEN);
    const notAsked = await createContest(league.id, event.id, 'Not asked', ContestStatus.OPEN);
    for (const [contest, rules] of [
      [tiered, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }],
      [pickEm, { contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null }],
      [notAsked, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }],
    ] as const) {
      await getPrisma().contestConfiguration.create({
        data: { scoringConfigurationId: await templateScoringConfigurationId(getPrisma(), await contestTemplateId(getPrisma(), contest.id)), contestId: contest.id, templateId: await contestTemplateId(getPrisma(), contest.id), rulesConfigurationId: await newRulesConfigurationId(getPrisma(), rules) },
      });
    }
    const repository = asWriteRouteCalls(integrationAdapters().contestConfigurations);

    const asked = [tiered.id, pickEm.id, noRules.id];
    const [rules, scoringSetups, limits] = [await repository.findRulesByContests(asked), await repository.findScoringSetupByContests(asked), await repository.findEntryLimitsByContests(asked)];

    expect(rules).toEqual(new Map<string, ContestRules>([
      [tiered.id, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }],
      [pickEm.id, { contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null }],
    ]));
    expect(new Map([...scoringSetups].map(([contestId, setup]) => [contestId, setup.rules]))).toEqual(rules);
    expect(limits).toEqual(new Map([[tiered.id, { maxEntriesPerSquad: null }], [pickEm.id, { maxEntriesPerSquad: null }]]));
    await expect(repository.findRulesByContests([])).resolves.toEqual(new Map());
    await expect(repository.findScoringSetupByContests([])).resolves.toEqual(new Map());
    await expect(repository.findEntryLimitsByContests([])).resolves.toEqual(new Map());
  });

  it.each(Object.values(ContestType))('answers a %s contest\'s rules, pick reads and scoring reads from its own settings row, a bracket\'s having none', async (contestType) => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, `Parts of ${contestType}`, ContestStatus.DRAFT);
    const rules = testRules(contestType);
    const tiebreaker = { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 40 };
    const whole = await writeFixtureConfiguration(getPrisma(), {
      contestId: contest.id, templateId: await contestTemplateId(getPrisma(), contest.id), rules, maxEntriesPerSquad: 3, scoring: TEST_SCORING,
    }, tiebreaker);
    const repository = asWriteRouteCalls(integrationAdapters().contestConfigurations);

    await expect(repository.findRulesByContest(contest.id)).resolves.toEqual(rules);
    await expect(repository.findRosterRulesByContest(contest.id)).resolves.toEqual({ rules, coverageMode: whole.coverageMode });
    await expect(repository.findPickSetupByContest(contest.id)).resolves.toEqual({ rules, coverageMode: whole.coverageMode, tiebreaker });
    await expect(repository.findGamePickRulesByContest(contest.id)).resolves.toEqual({ rules, tiebreaker });
    await expect(repository.findScoringSetupByContest(contest.id)).resolves.toEqual({ rules, scoring: TEST_SCORING, tiebreaker });
    await expect(repository.findRosterScoringByContest(contest.id)).resolves.toEqual({ rules, coverageMode: whole.coverageMode, scoring: TEST_SCORING, tiebreaker });
    await expect(repository.findBracketScoringByContest(contest.id)).resolves.toEqual({ scoring: TEST_SCORING, tiebreaker });
    await expect(repository.findScoringDefinitionByContest(contest.id)).resolves.toBe(TEST_SCORING.scoringDefinition);
    await expect(repository.findTiebreakerByContest(contest.id)).resolves.toEqual(tiebreaker);
    await expect(repository.findEntryLimitByContest(contest.id)).resolves.toEqual({ maxEntriesPerSquad: 3 });
    await expect(repository.findSummarySettingsByContest(contest.id)).resolves.toEqual({ rules, scoring: TEST_SCORING, maxEntriesPerSquad: 3 });
  });

  it('reads several contests\' tiebreakers in one statement, leaving out a contest with none, one with no configuration and one not asked for', async () => {
    const { league, event } = await createLeagueAndEvent();
    const tiebreaker = { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 40 };
    const contests = await Promise.all(['With one', 'With none', 'No configuration', 'Not asked'].map((name) => createContest(league.id, event.id, name, ContestStatus.DRAFT)));
    const [withOne, withNone, bare, notAsked] = contests.map(({ id }) => id);
    for (const [contestId, its] of [[withOne, tiebreaker], [withNone, null], [notAsked, tiebreaker]] as const) {
      await writeFixtureConfiguration(getPrisma(), {
        contestId: expectDefined(contestId), templateId: await contestTemplateId(getPrisma(), expectDefined(contestId)), rules: testRules(ContestType.TIERED), maxEntriesPerSquad: null, scoring: TEST_SCORING,
      }, its);
    }

    const { result, statements } = await recordStatements(() => integrationAdapters().contestConfigurations.findTiebreakersByContests([withOne, withNone, bare].map((id) => expectDefined(id))));

    expect(result).toEqual(new Map([[withOne, tiebreaker]]));
    expect(statements).toHaveLength(1);
  });

  it('reads each part in one statement, joining only the tables that part is made of', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'One statement', ContestStatus.DRAFT);
    await withFixtureConfiguration(getPrisma(), contest);
    const repository = integrationAdapters().contestConfigurations;
    const reads = {
      rules: () => repository.findRulesByContest(contest.id),
      rosterRules: () => repository.findRosterRulesByContest(contest.id),
      pickSetup: () => repository.findPickSetupByContest(contest.id),
      gamePickRules: () => repository.findGamePickRulesByContest(contest.id),
      tiebreaker: () => repository.findTiebreakerByContest(contest.id),
      entryLimit: () => repository.findEntryLimitByContest(contest.id),
      scoringSetup: () => repository.findScoringSetupByContest(contest.id),
      rosterScoring: () => repository.findRosterScoringByContest(contest.id),
      bracketScoring: () => repository.findBracketScoringByContest(contest.id),
      scoringDefinition: () => repository.findScoringDefinitionByContest(contest.id),
      summary: () => repository.findSummarySettingsByContest(contest.id),
      forEdit: () => repository.findForEditByContest(contest.id),
    };

    const tables = { rules: 'contest_rules_', template: 'contest_config_templates', scoring: 'contest_scoring_finish_points', tiebreaker: 'contest_scoring_tiebreakers' };
    const read: Record<string, { statements: number; joins: string[] }> = {};
    for (const [part, run] of Object.entries(reads)) {
      const { statements } = await recordStatements<unknown>(run);
      const sql = statements.map((statement) => statement.sql).join('\n');
      read[part] = { statements: statements.length, joins: Object.entries(tables).flatMap(([joined, table]) => (sql.includes(table) ? [joined] : [])) };
    }

    expect(read).toEqual({
      rules: { statements: 1, joins: ['rules'] },
      rosterRules: { statements: 1, joins: ['rules', 'template'] },
      pickSetup: { statements: 1, joins: ['rules', 'template', 'tiebreaker'] },
      gamePickRules: { statements: 1, joins: ['rules', 'tiebreaker'] },
      tiebreaker: { statements: 1, joins: ['tiebreaker'] },
      entryLimit: { statements: 1, joins: [] },
      scoringSetup: { statements: 1, joins: ['rules', 'scoring', 'tiebreaker'] },
      rosterScoring: { statements: 1, joins: ['rules', 'template', 'scoring', 'tiebreaker'] },
      bracketScoring: { statements: 1, joins: ['scoring', 'tiebreaker'] },
      scoringDefinition: { statements: 1, joins: [] },
      summary: { statements: 1, joins: ['rules', 'scoring'] },
      forEdit: { statements: 1, joins: ['rules', 'template', 'scoring', 'tiebreaker'] },
    });
  });

  it.each([
    ['findRulesByContests', async (ids: readonly string[]) => (await integrationAdapters().contestConfigurations.findRulesByContests(ids)).size],
    ['findTiebreakersByContests', async (ids: readonly string[]) => { await integrationAdapters().contestConfigurations.findTiebreakersByContests(ids); return ids.length; }],
    ['findScoringSetupByContests', async (ids: readonly string[]) => (await integrationAdapters().contestConfigurations.findScoringSetupByContests(ids)).size],
    ['findRosterScoringByContests', async (ids: readonly string[]) => (await integrationAdapters().contestConfigurations.findRosterScoringByContests(ids)).size],
    ['findBracketScoringByContests', async (ids: readonly string[]) => (await integrationAdapters().contestConfigurations.findBracketScoringByContests(ids)).size],
    ['findEntryLimitsByContests', async (ids: readonly string[]) => (await integrationAdapters().contestConfigurations.findEntryLimitsByContests(ids)).size],
  ] as const)('%s reads 20 contests in the same statements as 2', async (_read, countRead) => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const { league, event } = await createLeagueAndEvent();
        const contestIds: string[] = [];
        for (let index = 0; index < rows; index += 1) {
          const contest = await createContest(league.id, event.id, `Batch ${String(index)}`, ContestStatus.DRAFT);
          await withFixtureConfiguration(getPrisma(), contest);
          contestIds.push(contest.id);
        }
        return contestIds;
      },
      call: countRead,
      rowsShown: (count) => count,
    });
  });
});

describe('ContestConfigurationRepository scoring (#2018)', () => {
  const FINISH: ContestScoring = {
    scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
    settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 },
  };

  async function draftContest(name: string) {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, name, ContestStatus.DRAFT);
    return { contest, templateId: await contestTemplateId(getPrisma(), contest.id) };
  }

  it('writes a configuration\'s scoring as its definition and settings rows, and reads them back typed, place points in place order', async () => {
    const { contest, templateId } = await draftContest('Typed scoring');
    const repository = asWriteRouteCalls(integrationAdapters().contestConfigurations);

    const created = await writeFixtureConfiguration(getPrisma(), {
      contestId: contest.id,
      templateId,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 },
      maxEntriesPerSquad: null,
      scoring: FINISH,
    }, null);

    expect(created.scoring).toEqual(FINISH);
    await expect(repository.findScoringSetupByContest(contest.id)).resolves.toMatchObject({ scoring: FINISH });
    const { scoringConfigurationId } = await getPrisma().contestConfiguration.findUniqueOrThrow({ where: { id: created.id }, select: { scoringConfigurationId: true } });
    await expect(getPrisma().contestScoringFinishPlacePoints.count({ where: { configurationId: scoringConfigurationId } })).resolves.toBe(3);
  });

  it('replaces the settings rows when a configuration\'s scoring changes, leaving none of the old definition\'s behind', async () => {
    const { contest, templateId } = await draftContest('Replaced scoring');
    const repository = asWriteRouteCalls(integrationAdapters().contestConfigurations);
    const created = await writeFixtureConfiguration(getPrisma(), {
      contestId: contest.id,
      templateId,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 },
      maxEntriesPerSquad: null,
      scoring: FINISH,
    }, null);
    const knockout: ContestScoring = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 1, nonKnockoutPointsPerWin: null } };

    const updated = await repository.editSettings(created.id, { rules: created.rules, maxEntriesPerSquad: null, scoring: knockout });

    expect(updated.scoring).toEqual(knockout);
    const { scoringConfigurationId: configurationId } = await getPrisma().contestConfiguration.findUniqueOrThrow({ where: { id: created.id }, select: { scoringConfigurationId: true } });
    await expect(Promise.all([
      getPrisma().contestScoringFinishPoints.count({ where: { configurationId } }),
      getPrisma().contestScoringFinishPlacePoints.count({ where: { configurationId } }),
      getPrisma().contestScoringGamePoints.count({ where: { configurationId } }),
    ])).resolves.toEqual([0, 0, 1]);
  });

  it('replaces a configuration\'s rules when they change, keeping its scoring', async () => {
    const { contest, templateId } = await draftContest('Replaced rules');
    const repository = asWriteRouteCalls(integrationAdapters().contestConfigurations);
    const created = await writeFixtureConfiguration(getPrisma(), {
      contestId: contest.id,
      templateId,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 },
      maxEntriesPerSquad: null,
      scoring: FINISH,
    }, null);

    const updated = await repository.editSettings(created.id, { rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }, maxEntriesPerSquad: null });

    expect(updated).toMatchObject({ rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }, scoring: FINISH });
    await expect(repository.findForEditByContest(contest.id)).resolves.toMatchObject({ rules: { picksPerTier: 2, countedScores: 4 } });
  });

  it('moves the contest\'s own last change when only its rules are edited, so an open contest page reads it again (#4095)', async () => {
    const { contest, templateId } = await draftContest('Rules alone');
    const rules: ContestRules = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 };
    const created = await writeFixtureConfiguration(getPrisma(), { contestId: contest.id, templateId, rules, maxEntriesPerSquad: null, scoring: FINISH }, null);
    const before = expectDefined(await repos().contests.findRowById(contest.id));

    await asWriteRouteCalls(integrationAdapters().contestConfigurations).editSettings(created.id, { rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }, maxEntriesPerSquad: null });

    const after = expectDefined(await repos().contests.findRowById(contest.id));
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after.name).toBe(before.name);
  });

  it('refuses a settings row of another definition than its configuration\'s, so a row cannot score a configuration it does not describe', async () => {
    const { contest, templateId } = await draftContest('Mismatched settings');
    const created = await writeFixtureConfiguration(getPrisma(), {
      contestId: contest.id,
      templateId,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 },
      maxEntriesPerSquad: null,
      scoring: FINISH,
    }, null);

    const { scoringConfigurationId } = await getPrisma().contestConfiguration.findUniqueOrThrow({ where: { id: created.id }, select: { scoringConfigurationId: true } });
    await expect(getPrisma().contestScoringGamePoints.create({
      data: { configurationId: scoringConfigurationId, scoringDefinition: 'KNOCKOUT_ROUND_POINTS', pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0, pickBasis: 'STRAIGHT_UP' },
    })).rejects.toThrow();
  });
});

describe('ContestSetupRepository', () => {
  // Golf's reference templates share the sport, so these carry a key prefix of their own: the
  // cleanup removes only them, and each assertion reads only them.
  const prefix = `itest-${randomUUID().slice(0, 8)}-`;
  const ours = <T extends { templateKey: string }>(templates: T[]) =>
    templates.filter((template) => template.templateKey.startsWith(prefix));
  afterEach(async () => {
    await getPrisma().contestConfigTemplate.deleteMany({ where: { templateKey: { startsWith: prefix } } });
  });

  /** Two golf sport leagues, a PGA-style and an LPGA-style tour, for league-scoped templates (#624). */
  async function createGolfLeagues() {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const suffix = randomUUID().slice(0, 8);
    const [pga, lpga] = await Promise.all([
      prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `PGA-style ${suffix}` } }),
      prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `LPGA-style ${suffix}` } }),
    ]);
    return { pga, lpga };
  }

  /**
   * Every template belongs to one sport league (#1825); one with no league named goes in a scratch
   * league. It covers the slot definitions given (#2010), which must be its league's.
   */
  async function createTemplate(key: string, slotDefinitionIds: readonly string[], sortOrder: number, sportLeagueId?: string, { isDefault = false, pickEm = false } = {}) {
    const template = await getPrisma().contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
        sportLeagueId: sportLeagueId ?? (await createGolfLeagues()).pga.id,
        coverageMode: TemplateCoverageMode.ONE_SLOT,
        contestType: pickEm ? ContestType.PICK_EM : ContestType.TIERED,
        templateKey: `${prefix}${key}`,
        name: `Template ${key}`,
        description: 'Integration template',
        sortOrder,
        isDefault,
        rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), pickEm
          ? { contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null }
          : { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 }),
      },
    });
    await getPrisma().contestConfigTemplateSlot.createMany({
      data: slotDefinitionIds.map((sportLeagueCompetitionSlotId) => ({ sportLeagueId: template.sportLeagueId, templateId: template.id, sportLeagueCompetitionSlotId })),
    });
    return template;
  }

  /** Switches a template off, as the root admin does. */
  async function switchOff(templateId: string) {
    await asWriteRouteCalls(integrationAdapters().contestSetups).editSetup(templateId, { active: false });
  }

  it('findSetupChoicesCovering returns Create contest\'s choices without their slots: the league\'s active templates covering any slot definition asked for, in sort order, leaving out one covering only others, one covering none, a switched-off one and another league\'s', async () => {
    const { pga, lpga } = await createGolfLeagues();
    const masters = await keyedSlotDefinitionId(getPrisma(), pga.id, 'MASTERS');
    const open = await keyedSlotDefinitionId(getPrisma(), pga.id, 'OPEN');
    const lpgaMajor = await keyedSlotDefinitionId(getPrisma(), lpga.id, 'MAJOR');
    await createTemplate('both', [masters, open], 2, pga.id);
    await createTemplate('masters', [masters], 1, pga.id);
    await createTemplate('open', [open], 0, pga.id);
    await createTemplate('none', [], 3, pga.id);
    await switchOff((await createTemplate('retired', [masters], 4, pga.id)).id);
    await createTemplate('lpga-major', [lpgaMajor], 0, lpga.id);

    const templates = await asWriteRouteCalls(integrationAdapters().contestSetups).findSetupChoicesCovering(pga.id, [masters, lpgaMajor]);

    expect(ours(templates).map((template) => template.templateKey)).toEqual([`${prefix}masters`, `${prefix}both`]);
    // Set up reads no setup's slots, so the read answers none.
    expect(ours(templates).every((template) => !('slots' in template))).toBe(true);
  });

  it('findSetupChoicesCovering returns nothing for no slot definition, without reading', async () => {
    const { pga } = await createGolfLeagues();
    await createTemplate('none', [], 0, pga.id);

    await expect(asWriteRouteCalls(integrationAdapters().contestSetups).findSetupChoicesCovering(pga.id, [])).resolves.toEqual([]);
  });

  it("findSetupsOfSportLeague returns a sport league's own templates, switched-off ones too, never another league's copy of the same setup", async () => {
    const { pga, lpga } = await createGolfLeagues();
    await createTemplate('lpga', [], 1, lpga.id);
    await switchOff((await createTemplate('lpga-retired', [], 2, lpga.id)).id);
    await createTemplate('pga', [], 2, pga.id);

    const forLpga = await asWriteRouteCalls(integrationAdapters().contestSetups).findSetupsOfSportLeague(lpga.id);

    expect(ours(forLpga).map((template) => [template.templateKey, template.sportLeagueId, template.active])).toEqual([
      [`${prefix}lpga`, lpga.id, true],
      [`${prefix}lpga-retired`, lpga.id, false],
    ]);
  });

  it('findSetupsOfSportLeague lists a league\'s templates in the catalog order, its defaults first, then by sort order, so a client keeps the order (#3140)', async () => {
    const { pga } = await createGolfLeagues();
    await createTemplate('variation', [], 1, pga.id);
    await createTemplate('pick-em-default', [], 7, pga.id, { isDefault: true, pickEm: true });
    await createTemplate('tiered-default', [], 5, pga.id, { isDefault: true });

    const listed = await asWriteRouteCalls(integrationAdapters().contestSetups).findSetupsOfSportLeague(pga.id);

    expect(ours(listed).map((template) => template.templateKey)).toEqual([`${prefix}tiered-default`, `${prefix}pick-em-default`, `${prefix}variation`]);
  });

  it('findContestTypesOfSetups lists each league\'s formats where their defaults sit, not where a lower-sorted variation sits, and only active ones (#3140)', async () => {
    const { pga, lpga } = await createGolfLeagues();
    await createTemplate('tiered-variation', [], 1, pga.id);
    await createTemplate('pick-em-default', [], 3, pga.id, { isDefault: true, pickEm: true });
    await createTemplate('tiered-default', [], 5, pga.id, { isDefault: true });
    await switchOff((await createTemplate('lpga-retired', [], 1, lpga.id)).id);

    const offered = await asWriteRouteCalls(integrationAdapters().contestSetups).findContestTypesOfSetups([pga.id, lpga.id]);

    expect(offered.get(pga.id)).toEqual([typeDefinitionOf(ContestType.PICK_EM), typeDefinitionOf(ContestType.TIERED)]);
    expect(offered.has(lpga.id)).toBe(false);
  });

  it('PrismaContestSetupRepository.hasSetupPickingPlayers is yes only for a league with an active template of a contest picking players', async () => {
    const { pga, lpga } = await createGolfLeagues();
    const repository = asWriteRouteCalls(integrationAdapters().contestSetups);
    await createTemplate('tiered-only', [], 1, lpga.id);
    const cardId = await playerPickTemplate(getPrisma(), pga.id);

    await expect(repository.hasSetupPickingPlayers(pga.id)).resolves.toBe(true);
    await expect(repository.hasSetupPickingPlayers(lpga.id)).resolves.toBe(false);
    await switchOff(cardId);
    await expect(repository.hasSetupPickingPlayers(pga.id)).resolves.toBe(false);
  });

  it('PrismaContestSetupRepository.findSlotDefinitionIdsOfSetups names the slot definitions asked for that an active template lists, once each, leaving out one only a switched-off template lists and one none lists', async () => {
    const { pga } = await createGolfLeagues();
    const definition = (key: string) => keyedSlotDefinitionId(getPrisma(), pga.id, key);
    const [masters, open, retired, free] = [await definition('MASTERS'), await definition('US_OPEN'), await definition('RETIRED'), await definition('FREE')];
    await createTemplate('lists-one', [masters], 1, pga.id);
    await createTemplate('lists-both', [masters, open], 2, pga.id);
    await switchOff((await createTemplate('lists-retired', [retired], 3, pga.id)).id);
    const repository = asWriteRouteCalls(integrationAdapters().contestSetups);

    await expect(repository.findSlotDefinitionIdsOfSetups(pga.id, [masters, retired, free])).resolves.toEqual(new Set([masters]));
    await expect(repository.findSlotDefinitionIdsOfSetups(pga.id, [masters, open])).resolves.toEqual(new Set([masters, open]));
    await expect(repository.findSlotDefinitionIdsOfSetups(pga.id, [])).resolves.toEqual(new Set());
  });

  it('PrismaContestSetupRepository.findSlotDefinitionIdsOfTieredSetups names each slot definition a tiered template of the league lists once, switched on or off, leaving out another contest type\'s and another league\'s', async () => {
    const { pga, lpga } = await createGolfLeagues();
    const definition = (key: string) => keyedSlotDefinitionId(getPrisma(), pga.id, key);
    const [masters, open, retired] = [await definition('MASTERS'), await definition('US_OPEN'), await definition('RETIRED')];
    await createTemplate('tiered-one', [masters], 1, pga.id);
    await createTemplate('tiered-both', [masters, open], 2, pga.id);
    await switchOff((await createTemplate('tiered-off', [retired], 3, pga.id)).id);
    await playerPickTemplate(getPrisma(), pga.id);
    await createTemplate('other-tour', [await keyedSlotDefinitionId(getPrisma(), lpga.id, 'EVIAN')], 1, lpga.id);
    const repository = asWriteRouteCalls(integrationAdapters().contestSetups);

    expect((await repository.findSlotDefinitionIdsOfTieredSetups(pga.id)).sort()).toEqual([masters, open, retired].sort());
    await expect(repository.findSlotDefinitionIdsOfTieredSetups(randomUUID())).resolves.toEqual([]);
  });

  it('findSetupCatalogEntries returns every switched-on sport league\'s active setups in the catalog order, defaults first, with their league and sport, leaving out a switched-off setup and a switched-off league\'s', async () => {
    const { pga, lpga } = await createGolfLeagues();
    await createTemplate('pga-second', [], 2, pga.id);
    await createTemplate('pga-default', [], 3, pga.id, { isDefault: true });
    await switchOff((await createTemplate('pga-retired', [], 0, pga.id)).id);
    await createTemplate('lpga', [], 1, lpga.id);
    await getPrisma().sportLeague.update({ where: { id: lpga.id }, data: { isActive: false } });

    const entries = await asWriteRouteCalls(integrationAdapters().contestSetups).findSetupCatalogEntries();

    expect(ours(entries).map((entry) => entry.templateKey)).toEqual([`${prefix}pga-default`, `${prefix}pga-second`]);
    const { id, sportUrlSegment, ...named } = ours(entries)[0];
    expect([typeof id, typeof sportUrlSegment]).toEqual(['string', 'string']);
    expect(named).toEqual({
      templateKey: `${prefix}pga-default`, name: 'Template pga-default', description: 'Integration template', contestType: ContestType.TIERED, typeDefinition: typeDefinitionOf(ContestType.TIERED),
      sportLeagueId: pga.id, sportLeagueName: pga.name, sportLeagueUrlSegment: pga.urlSegment, sport: Sport.GOLF,
    });
  });

  it('findActiveSetupsOfLeagues returns the named sport leagues\' active templates, leaving out a switched-off one and another league\'s', async () => {
    const { pga, lpga } = await createGolfLeagues();
    await createTemplate('lpga', [], 1, lpga.id);
    await createTemplate('pga', [], 2, pga.id);
    await switchOff((await createTemplate('pga-retired', [], 0, pga.id)).id);
    const templates = asWriteRouteCalls(integrationAdapters().contestSetups);

    expect(ours(await templates.findActiveSetupsOfLeagues([pga.id])).map((template) => template.templateKey)).toEqual([`${prefix}pga`]);
    expect(ours(await templates.findActiveSetupsOfLeagues([pga.id, lpga.id])).map((template) => template.templateKey).sort()).toEqual([`${prefix}lpga`, `${prefix}pga`]);
    expect(await templates.findActiveSetupsOfLeagues([])).toEqual([]);
  });

  it('findDefaultSetupsListing returns the active default templates listing any of the slot definitions, leaving out a default listing none of them and one that is not a default (#3955)', async () => {
    const { pga } = await createGolfLeagues();
    const masters = await keyedSlotDefinitionId(getPrisma(), pga.id, 'MASTERS');
    const open = await keyedSlotDefinitionId(getPrisma(), pga.id, 'OPEN');
    await createTemplate('masters-default', [masters], 0, pga.id, { isDefault: true });
    await createTemplate('open-default', [open], 1, pga.id, { isDefault: true, pickEm: true });
    await createTemplate('masters-other', [masters], 2, pga.id);
    const templates = asWriteRouteCalls(integrationAdapters().contestSetups);

    expect(ours(await templates.findDefaultSetupsListing([masters])).map((template) => template.templateKey)).toEqual([`${prefix}masters-default`]);
    expect(await templates.findDefaultSetupsListing([])).toEqual([]);
  });

  it('findFirstSetUpWeekSlotIds answers each competition\'s first week that an active setup lists, default or not, passing over a week only a switched-off setup lists and a cancelled week, and nothing for no competitions (#2020, #3955)', async () => {
    const prisma = getPrisma();
    const { pga } = await createGolfLeagues();
    const startsAt = new Date(Date.now() + 30 * 86_400_000);
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, pga.id, startsAt.getUTCFullYear());
    const { event } = await createEventOnRoundSlots(prisma, { sportLeagueId: pga.id, sportLeagueSeasonId, name: `Weeks ${prefix}`, status: 'SCHEDULED' }, [1, 2, 3, 4].map((weekNumber) => ({
      slotKind: 'WEEK' as const, weekNumber, key: `WEEK_${String(weekNumber)}`, name: `Week ${String(weekNumber)}`, startsAt: new Date(startsAt.getTime() + weekNumber * 7 * 86_400_000),
    })));
    await makeSeasonCurrent(prisma, pga.id, sportLeagueSeasonId);
    const week = (weekNumber: number) => keyedSlotDefinitionId(prisma, pga.id, `WEEK_${String(weekNumber)}`, { slotKind: 'WEEK', weekNumber });
    await switchOff((await createTemplate('week-1-retired', [await week(1)], 0, pga.id, { pickEm: true })).id);
    await createTemplate('week-2-other', [await week(2), await week(3)], 1, pga.id, { pickEm: true });
    await createTemplate('week-3-default', [await week(3)], 0, pga.id, { isDefault: true, pickEm: true });
    const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { eventSlot: { sportEventId: event.id } }, select: { id: true, sportLeagueSeasonCompetitionId: true, definition: { select: { weekNumber: true } } } });
    const slotOfWeek = (weekNumber: number) => slots.find((slot) => slot.definition.weekNumber === weekNumber)?.id;
    const competitionIds = [...new Set(slots.map((slot) => slot.sportLeagueSeasonCompetitionId))];
    const repository = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const { result: first, statements } = await recordStatements(() => repository.findFirstSetUpWeekSlotIds(competitionIds));
    // One week slot of each competition leaves the database: the read is joined and limited.
    expect(statements).toHaveLength(1);
    expect(statements[0].sql).toMatch(/LEFT JOIN LATERAL[\s\S]*LIMIT/);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: slotOfWeek(2) }, data: { status: 'CANCELLED' } });
    const afterCancelling = await repository.findFirstSetUpWeekSlotIds(competitionIds);

    expect(first).toEqual([slotOfWeek(2)]);
    expect(afterCancelling).toEqual([slotOfWeek(3)]);
    expect(await repository.findFirstSetUpWeekSlotIds([])).toEqual([]);
  });

  it('findDefaultListedSlotsStartingBetween returns the current Season\'s slots an active default setup lists that start after the first time and by the second, leaving out one starting later, one only a setup that is not a default lists, and one only a switched-off default lists (#3955)', async () => {
    const prisma = getPrisma();
    const { pga } = await createGolfLeagues();
    const now = new Date();
    const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, pga.id, inDays(5).getUTCFullYear());
    const { event } = await createEventOnRoundSlots(prisma, { sportLeagueId: pga.id, sportLeagueSeasonId, name: `Window ${prefix}`, status: 'SCHEDULED' }, [
      { slotKind: 'WEEK' as const, weekNumber: 1, key: 'WEEK_1', name: 'Week 1', startsAt: inDays(5) },
      { slotKind: 'WEEK' as const, weekNumber: 2, key: 'WEEK_2', name: 'Week 2', startsAt: inDays(6) },
      { slotKind: 'WEEK' as const, weekNumber: 3, key: 'WEEK_3', name: 'Week 3', startsAt: inDays(7) },
      { slotKind: 'WEEK' as const, weekNumber: 4, key: 'WEEK_4', name: 'Week 4', startsAt: inDays(20) },
    ]);
    await makeSeasonCurrent(prisma, pga.id, sportLeagueSeasonId);
    const week = (weekNumber: number) => keyedSlotDefinitionId(prisma, pga.id, `WEEK_${String(weekNumber)}`, { slotKind: 'WEEK', weekNumber });
    await createTemplate('weeks-1-and-4', [await week(1), await week(4)], 0, pga.id, { isDefault: true, pickEm: true });
    await createTemplate('week-2-other', [await week(2)], 1, pga.id, { pickEm: true });
    await switchOff((await createTemplate('week-3-retired', [await week(3)], 0, pga.id, { isDefault: true })).id);

    const found = await integrationAdapters().seasonSlotEvents.findDefaultListedSlotsStartingBetween(now, inDays(14));

    expect(found.filter((row) => row.sportEventId === event.id).map((row) => row.slot.weekNumber)).toEqual([1]);
  });

  it('findDefaultListedSlotsOfSportLeaguesStartingBetween returns the in-window default-listed slots of the sport leagues named and none of another\'s, and nothing for no sport leagues (#3955)', async () => {
    const prisma = getPrisma();
    const { pga, lpga } = await createGolfLeagues();
    const now = new Date();
    const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const eventOf = async (sportLeagueId: string) => {
      const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, inDays(5).getUTCFullYear());
      const { event } = await createEventOnRoundSlots(prisma, { sportLeagueId, sportLeagueSeasonId, name: `Favored ${prefix} ${sportLeagueId}`, status: 'SCHEDULED' }, [
        { slotKind: 'WEEK' as const, weekNumber: 1, key: 'WEEK_1', name: 'Week 1', startsAt: inDays(5) },
      ]);
      await makeSeasonCurrent(prisma, sportLeagueId, sportLeagueSeasonId);
      await createTemplate(`default-${sportLeagueId}`, [await keyedSlotDefinitionId(prisma, sportLeagueId, 'WEEK_1', { slotKind: 'WEEK', weekNumber: 1 })], 0, sportLeagueId, { isDefault: true, pickEm: true });
      return event;
    };
    const pgaEvent = await eventOf(pga.id);
    const lpgaEvent = await eventOf(lpga.id);
    const repository = integrationAdapters().seasonSlotEvents;

    const found = await repository.findDefaultListedSlotsOfSportLeaguesStartingBetween([pga.id], now, inDays(14));

    expect(found.map((row) => row.sportEventId)).toContain(pgaEvent.id);
    expect(found.map((row) => row.sportEventId)).not.toContain(lpgaEvent.id);
    expect(found.every((row) => row.sportLeagueId === pga.id)).toBe(true);
    expect(await repository.findDefaultListedSlotsOfSportLeaguesStartingBetween([], now, inDays(14))).toEqual([]);
  });

  it("refuses a template covering another sport league's slot definition", async () => {
    const { pga, lpga } = await createGolfLeagues();
    const pgaMajor = await keyedSlotDefinitionId(getPrisma(), pga.id, 'MAJOR');

    await expect(createTemplate('crossed', [pgaMajor], 0, lpga.id)).rejects.toThrow();
  });

  it('lets two sport leagues each hold a setup with the same key, but refuses a second one in the same league', async () => {
    const { pga, lpga } = await createGolfLeagues();
    await createTemplate('shared', [], 0, pga.id);
    await createTemplate('shared', [], 0, lpga.id);

    await expect(createTemplate('shared', [], 0, lpga.id)).rejects.toThrow();
  });

  it('refuses to delete a sport league that still has a template of its own', async () => {
    const { lpga } = await createGolfLeagues();
    await createTemplate('lpga', [], 0, lpga.id);

    await expect(getPrisma().sportLeague.delete({ where: { id: lpga.id } })).rejects.toThrow();
  });

  it('updates only the fields given, and a switched-off template leaves the active templates', async () => {
    const kept = await createTemplate('kept', [], 0);
    const retired = await createTemplate('retired', [], 1);
    const repo = asWriteRouteCalls(integrationAdapters().contestSetups);

    const updated = await repo.editSetup(retired.id, { name: 'Retired Template', active: false });

    expect(updated).toEqual(expect.objectContaining({
      name: 'Retired Template',
      active: false,
      description: 'Integration template',
      sortOrder: 1,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
    }));
    const active = await repo.findActiveSetupsOfLeagues([kept.sportLeagueId]);
    expect(ours(active).map((template) => template.id)).toEqual([kept.id]);
  });

  it('reads a template by id with its rules and slots, and null for no template', async () => {
    const template = await createTemplate('by-id', [], 4);
    const repo = asWriteRouteCalls(integrationAdapters().contestSetups);

    await expect(repo.findSetupById(template.id)).resolves.toMatchObject({ id: template.id, templateKey: `${prefix}by-id`, sortOrder: 4, rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 } });
    await expect(repo.findSetupById(randomUUID())).resolves.toBeNull();
  });

  it('[leaves-others] PrismaContestSetupRepository.editSetup replaces a template\'s scoring settings (replaceScoring), leaving another template\'s as they were', async () => {
    const [changed, other] = [await createTemplate('rescored', [], 0), await createTemplate('unchanged', [], 1)];
    const repo = asWriteRouteCalls(integrationAdapters().contestSetups);
    const before = await repo.findSetupById(other.id);
    const finish: ContestScoring = {
      scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
      settings: { places: [{ place: 1, points: 7 }, { place: 2, points: 2 }], didNotFinishPoints: 0 },
    };

    const updated = await repo.editSetup(changed.id, { scoring: finish });

    expect(updated.scoring).toEqual(finish);
    await expect(repo.findSetupById(other.id)).resolves.toMatchObject({ scoring: expectDefined(before).scoring });
  });

  it('[leaves-others] PrismaContestSetupRepository.editSetup makes a template its league\'s default for its contest type, taking the default from the one that had it, and replaces the slot definitions it covers and its rules (replaceRules), leaving another league\'s default and its rules', async () => {
    const { pga, lpga } = await createGolfLeagues();
    const masters = await keyedSlotDefinitionId(getPrisma(), pga.id, 'MASTERS');
    const open = await keyedSlotDefinitionId(getPrisma(), pga.id, 'OPEN');
    const previous = await createTemplate('previous', [masters], 0, pga.id);
    await getPrisma().contestConfigTemplate.update({ where: { id: previous.id }, data: { isDefault: true } });
    const next = await createTemplate('next', [masters], 1, pga.id);
    const elsewhere = await createTemplate('elsewhere', [], 2, lpga.id);
    await getPrisma().contestConfigTemplate.update({ where: { id: elsewhere.id }, data: { isDefault: true } });
    const repo = asWriteRouteCalls(integrationAdapters().contestSetups);
    const elsewhereBefore = await repo.findSetupById(elsewhere.id);

    const updated = await repo.editSetup(next.id, {
      isDefault: true,
      slotDefinitionIds: [open, open],
      coverageMode: TemplateCoverageMode.ALL_LISTED,
      description: 'Every listed slot',
      sortOrder: 5,
      rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 2 },
    });

    expect(updated).toEqual(expect.objectContaining({
      isDefault: true,
      coverageMode: TemplateCoverageMode.ALL_LISTED,
      description: 'Every listed slot',
      sortOrder: 5,
      rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 2 },
    }));
    expect(updated.slots.map((slot) => slot.id)).toEqual([open]);
    expect((await getPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: previous.id } })).isDefault).toBe(false);
    await expect(repo.findSetupById(elsewhere.id)).resolves.toEqual(elsewhereBefore);
    expect(elsewhereBefore).toMatchObject({ isDefault: true });
  });

  it('SlotDefinitionReader.findOfSportLeague finds only the league\'s own slot definitions asked for, and none for an empty ask without reading', async () => {
    const { pga, lpga } = await createGolfLeagues();
    const masters = await keyedSlotDefinitionId(getPrisma(), pga.id, 'MASTERS');
    const lpgaMajor = await keyedSlotDefinitionId(getPrisma(), lpga.id, 'MAJOR');
    const { slotDefinitions } = integrationAdapters();

    const found = await slotDefinitions.findOfSportLeague(pga.id, [masters, lpgaMajor]);

    expect(found.map((slot) => [slot.id, slot.key])).toEqual([[masters, 'MASTERS']]);
    await expect(slotDefinitions.findOfSportLeague(pga.id, [])).resolves.toEqual([]);
  });
});

describe('ContestRepository.findLeaderboardInputVersions — the teams in its key', () => {
  it('keys a contest on the latest change to a team with an entry in it, not on a team of its league with none', async () => {
    const prisma = getPrisma();
    const { league, squads: [entered, idle], event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Team key');
    await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: entered.id, entryNumber: 1, name: 'Entered' } });
    const enteredAt = new Date('2026-06-07T20:00:00.000Z');
    await prisma.squad.update({ where: { id: entered.id }, data: { updatedAt: enteredAt } });
    await prisma.squad.update({ where: { id: idle.id }, data: { updatedAt: new Date('2026-06-07T21:00:00.000Z') } });

    const [versions] = await repos().contests.findLeaderboardInputVersions([contest.id]);

    expect(versions.latestTeamUpdatedAt).toEqual(enteredAt);
  });

  // Every row of a kind is stored lowest id first, holding the earlier time, so whatever order a
  // read without its sort met them in, the first one met is the earlier: only the sort finds the later.
  const sortedIds = (count: number) => Array.from({ length: count }, () => randomUUID()).sort((left, right) => left.localeCompare(right));

  it('keys a contest on its latest changed entry and team, not on the first one stored', async () => {
    const prisma = getPrisma();
    const { league, owner, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Latest key');
    const earlier = new Date('2026-06-07T20:00:00.000Z');
    const later = new Date('2026-06-07T21:00:00.000Z');
    const [firstSquadId, secondSquadId] = sortedIds(2);
    const [firstEntryId, secondEntryId] = sortedIds(2);
    for (const [squadId, entryId, updatedAt] of [[firstSquadId, firstEntryId, earlier], [secondSquadId, secondEntryId, later]] as const) {
      await prisma.squad.create({ data: { id: squadId, leagueId: league.id, createdBy: owner.user.id, name: `Keyed ${squadId.slice(0, 8)}` } });
      await prisma.contestEntry.create({ data: { id: entryId, contestId: contest.id, squadId, entryNumber: 1, name: 'Keyed', updatedAt } });
      await prisma.squad.update({ where: { id: squadId }, data: { updatedAt } });
    }

    const [versions] = await repos().contests.findLeaderboardInputVersions([contest.id]);

    expect([versions.latestEntryUpdatedAt, versions.latestTeamUpdatedAt]).toEqual([later, later]);
  });

  it('keys a contest on its latest changed standing, entry slot and slot standing, not on the first one stored', async () => {
    const prisma = getPrisma();
    const { league, squads: [first, second], event } = await createLeagueAndEvent();
    const totals = await createContest(league.id, event.id, 'Totals key');
    const slots = await createContest(league.id, event.id, 'Slots key');
    const earlier = new Date('2026-06-07T20:00:00.000Z');
    const later = new Date('2026-06-07T21:00:00.000Z');
    const settled = { position: 1, displayPosition: '1', scoredPickCount: 1, totalScore: 1, asOf: earlier, settledAt: earlier };
    const [totalsEntryIds, standingIds, slotsEntryIds, entrySlotIds, slotStandingIds] = [sortedIds(2), sortedIds(2), sortedIds(2), sortedIds(2), sortedIds(2)];
    const slotId = await standingSlotOfEventRow(prisma, slots.id, event.id);
    for (const [index, [squad, updatedAt]] of ([[first, earlier], [second, later]] as const).entries()) {
      const totalsEntry = await prisma.contestEntry.create({ data: { id: totalsEntryIds[index], contestId: totals.id, squadId: squad.id, entryNumber: 1, name: 'Totals', updatedAt: earlier } });
      await prisma.contestEntryStanding.create({ data: { ...settled, id: standingIds[index], contestId: totals.id, contestEntryId: totalsEntry.id, updatedAt } });
      const slotsEntry = await prisma.contestEntry.create({ data: { id: slotsEntryIds[index], contestId: slots.id, squadId: squad.id, entryNumber: 1, name: 'Slots', updatedAt: earlier } });
      await prisma.contestEntrySlot.create({ data: { id: entrySlotIds[index], contestId: slots.id, contestEntryId: slotsEntry.id, contestSeasonSlotId: slotId, updatedAt } });
      await prisma.contestEntrySlotStanding.create({ data: { ...settled, id: slotStandingIds[index], contestId: slots.id, contestEntryId: slotsEntry.id, contestSeasonSlotId: slotId, updatedAt } });
    }

    const versions = await repos().contests.findLeaderboardInputVersions([totals.id, slots.id]);
    const of = (contestId: string) => expectDefined(versions.find((each) => each.contestId === contestId));

    expect(of(totals.id).latestStandingUpdatedAt).toEqual(later);
    expect([of(slots.id).latestEntrySlotUpdatedAt, of(slots.id).latestStandingUpdatedAt]).toEqual([later, later]);
  });
});

describe('ContestRepository — the order contests are read in', () => {
  it('reads an event\'s contests oldest first, and those created at the same moment by id, whatever order they were stored in, and a league\'s contests the same', async () => {
    const prisma = getPrisma();
    const { league, event } = await createLeagueAndEvent();
    const stored = [
      await createContest(league.id, event.id, 'Stored first', ContestStatus.OPEN),
      await createContest(league.id, event.id, 'Stored second', ContestStatus.OPEN),
      await createContest(league.id, event.id, 'Stored third', ContestStatus.OPEN),
    ];
    // Created last stored first, so only the read's order sorts them.
    for (const [index, contest] of stored.entries()) {
      await prisma.contest.update({ where: { id: contest.id }, data: { createdAt: new Date(Date.UTC(2026, 5, 7, 20, 10 - index)) } });
    }
    // Two created at the same moment, after the rest: the lower id first, though stored second.
    const [lowerId, higherId] = [randomUUID(), randomUUID()].sort((left, right) => left.localeCompare(right));
    const sameMoment = new Date(Date.UTC(2026, 5, 7, 20, 30));
    for (const [id, name] of [[higherId, 'Same moment, higher id'], [lowerId, 'Same moment, lower id']] as const) {
      const contest = await createContest(league.id, event.id, name, ContestStatus.OPEN);
      await prisma.$executeRaw`UPDATE contests SET id = ${id}::uuid, created_at = ${sameMoment} WHERE id = ${contest.id}::uuid`;
    }
    const oldestFirst = [...[...stored].reverse().map((contest) => contest.id), lowerId, higherId];

    expect((await repos().contests.findBySportEvent(event.id, [ContestStatus.OPEN])).map((contest) => contest.id)).toEqual(oldestFirst);
    expect((await repos().contests.findOpenByLeague(league.id)).map((contest) => contest.id)).toEqual(oldestFirst);
    expect((await repos().contests.findBySportEvents([event.id])).map((contest) => contest.id)).toEqual(oldestFirst);
    expect((await repos().contests.findLeagueContestsOnSportEvents(league.id, [event.id])).map((contest) => contest.id)).toEqual(oldestFirst);
    const [seasonSlotId] = (await coverageOfEvents(prisma, [event.id])).seasonSlotIds;
    expect((await repos().contests.findDueOnSeasonSlot({ seasonSlotId: expectDefined(seasonSlotId), resultsRevision: 0, finished: true })).map((contest) => contest.id)).toEqual(oldestFirst);
  });
});

describe('ContestEntryRepository — the order entries are read in', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 5, 7, 20, minute));

  it('reads a contest\'s entries by entry number, then the earlier created first, whatever order they were stored in, alone and among other contests', async () => {
    const prisma = getPrisma();
    const { league, squads: [alpha, bravo], event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Entry order');
    const contestSeasonSlotId = await entrySlotOf(contest.id, event.id);
    const entry = (squadId: string, entryNumber: number, minute: number) => prisma.contestEntry.create({
      data: { contestId: contest.id, squadId, entryNumber, name: `Entry ${minute}`, createdAt: at(minute), slots: { create: { contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED, submittedAt: at(minute) } } },
    });
    const alphaFirst = await entry(alpha.id, 1, 3);
    const bravoFirst = await entry(bravo.id, 1, 1);
    const alphaSecond = await entry(alpha.id, 2, 2);
    const bravoSecond = await entry(bravo.id, 2, 4);
    const expected = [bravoFirst.id, alphaFirst.id, alphaSecond.id, bravoSecond.id];

    expect((await repos().entries.findOnRosterBoards([contest.id])).map((row) => row.id)).toEqual(expected);
    expect((await repos().entries.findSubmitted(contest.id)).map((row) => row.id)).toEqual(expected);
    expect((await repos().entries.findSubmittedOfContests([contest.id])).map((row) => row.id)).toEqual(expected);
    expect((await repos().entries.findNamesByContest(contest.id)).map((row) => row.id)).toEqual(expected);
  });

  it('lists a contest\'s entries for its selection room in creation order, entries created at the same moment by id', async () => {
    const prisma = getPrisma();
    const { league, squads: [alpha, bravo], event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Room order');
    const [lowId, highId] = [randomUUID(), randomUUID()].sort();
    const entry = (id: string, squadId: string, entryNumber: number, minute: number) => prisma.contestEntry.create({ data: { id, contestId: contest.id, squadId, entryNumber, name: `Room ${entryNumber} ${minute}`, createdAt: at(minute) } });
    const late = await entry(randomUUID(), alpha.id, 1, 9);
    const tiedHigh = await entry(expectDefined(highId), bravo.id, 1, 5);
    const tiedLow = await entry(expectDefined(lowId), alpha.id, 2, 5);
    const early = await entry(randomUUID(), bravo.id, 2, 1);

    expect((await repos().entries.findByContest(contest.id)).map((row) => row.id)).toEqual([early.id, tiedLow.id, tiedHigh.id, late.id]);
  });
});

describe('ContestEntryRepository', () => {
  it('refuses an entry with contestFull once the contest holds its plan\'s entries per contest, counting drafts, and stores nothing (#947)', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Full House', ContestStatus.OPEN);
    await createEntry(contest.id, squads[0].id, 1, 'Only Draft');

    const result = await repos().entries.create(
      { contestId: contest.id, squadId: squads[1].id, nameOf: () => 'One Too Many', contestSeasonSlotIds: await entrySlotIdsOfContest(contest.id) },
      { entriesPerContest: () => 1, entriesPerSquad: null },
    );

    expect(result).toEqual({ status: 'contestFull', entriesPerContest: 1 });
    expect(await getPrisma().contestEntry.count({ where: { contestId: contest.id } })).toBe(1);
  });

  it('lets only one of a team\'s two entries pressed at once in when the contest allows one a team, the other refused squadLimitReached, never a server error', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Double Press', ContestStatus.OPEN);

    const contestSeasonSlotIds = await entrySlotIdsOfContest(contest.id);
    const results = await Promise.all([1, 2].map(() => repos().entries.create(
      { contestId: contest.id, squadId: squads[0].id, nameOf: (entryNumber) => `Press ${String(entryNumber)}`, contestSeasonSlotIds },
      { entriesPerContest: () => null, entriesPerSquad: 1 },
    )));

    expect(results.map((result) => result.status).sort()).toEqual(['created', 'squadLimitReached']);
    await expect(getPrisma().contestEntry.findMany({ where: { contestId: contest.id }, select: { entryNumber: true, name: true } })).resolves.toEqual([{ entryNumber: 1, name: 'Press 1' }]);
  });

  it('numbers a team\'s next entry past the highest it holds, so a number freed by a deleted entry is not taken again', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Numbering', ContestStatus.OPEN);
    const contestSeasonSlotIds = await entrySlotIdsOfContest(contest.id);
    const make = () => repos().entries.create({ contestId: contest.id, squadId: squads[0].id, nameOf: (entryNumber) => `Entry ${String(entryNumber)}`, contestSeasonSlotIds }, { entriesPerContest: () => null, entriesPerSquad: null });
    const first = await make();
    await make();
    if (first.status !== 'created') throw new Error('seed: first entry refused');
    await getPrisma().contestEntry.delete({ where: { id: first.entry.id } });

    const third = await make();

    expect(third.status === 'created' && [third.entry.entryNumber, third.entry.name]).toEqual([3, 'Entry 3']);
  });

  it('lets only one of two entries racing for a contest\'s last place in, the other refused contestFull (#947)', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Last Place', ContestStatus.OPEN);

    const contestSeasonSlotIds = await entrySlotIdsOfContest(contest.id);
    const results = await Promise.all(squads.map((squad, index) => repos().entries.create(
      { contestId: contest.id, squadId: squad.id, nameOf: () => `Racer ${index + 1}`, contestSeasonSlotIds },
      { entriesPerContest: () => 1, entriesPerSquad: null },
    )));

    expect(results.map((result) => result.status).sort()).toEqual(['contestFull', 'created']);
    expect(await getPrisma().contestEntry.count({ where: { contestId: contest.id } })).toBe(1);
  });

  it('hands the cap the contest\'s highest expansion read under its lock, so a contest expanded from 1 to 2 entries takes a second (#980)', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Expanded House', ContestStatus.OPEN);
    await addExpansion(league.id, contest.id, 1);
    await addExpansion(league.id, contest.id, 2);
    await createEntry(contest.id, squads[0].id, 1, 'First In');
    const seen: Array<number | null> = [];
    const cap = (expandedTo: number | null) => {
      seen.push(expandedTo);
      return Math.max(1, expandedTo ?? 0);
    };

    const second = await repos().entries.create(
      { contestId: contest.id, squadId: squads[1].id, nameOf: () => 'Second In', contestSeasonSlotIds: await entrySlotIdsOfContest(contest.id) },
      { entriesPerContest: cap, entriesPerSquad: null },
    );
    const third = await repos().entries.create(
      { contestId: contest.id, squadId: squads[0].id, nameOf: () => 'One Too Many', contestSeasonSlotIds: await entrySlotIdsOfContest(contest.id) },
      { entriesPerContest: cap, entriesPerSquad: null },
    );

    expect([second.status, third]).toEqual(['created', { status: 'contestFull', entriesPerContest: 2 }]);
    expect(seen).toEqual([2, 2]);
  });

  it('hands the cap no expansion for a contest that has none (#980)', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Plain House', ContestStatus.OPEN);
    const seen: Array<number | null> = [];

    await repos().entries.create(
      { contestId: contest.id, squadId: squads[0].id, nameOf: () => 'Plain', contestSeasonSlotIds: await entrySlotIdsOfContest(contest.id) },
      { entriesPerContest: (expandedTo) => { seen.push(expandedTo); return null; }, entriesPerSquad: null },
    );

    expect(seen).toEqual([null]);
  });

  it('creates an entry a DRAFT in each of its contest\'s events, with no submit time', async () => {
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, later.event.id], 'Born Drafts', ContestStatus.OPEN, ContestType.PICK_EM);

    const entry = await createEntry(contest.id, squads[0].id, 1, 'Newcomer');

    expect(await byEvent(entry)).toEqual([[event.id, 'DRAFT'], [later.event.id, 'DRAFT']].sort(([left], [right]) => left.localeCompare(right)));
    expect(entry.slots.every((row) => row.submittedAt === undefined)).toBe(true);
  });

  describe('PrismaContestEntryRepository.findById (#3973)', () => {
    it('reads one entry with its slot rows and no squad name, and answers null for an unknown id', async () => {
      const { league, squads, event } = await createLeagueAndEvent();
      const contest = await createContest(league.id, [event.id], 'One entry', ContestStatus.ACTIVE, ContestType.PICK_EM);
      const entry = await createEntry(contest.id, squads[0].id, 1, 'Only');
      await submitEntryEvent(entry.id, event.id, new Date());

      const found = expectDefined(await repos().entries.findById(entry.id));

      expect(found).toEqual(expect.objectContaining({ id: entry.id, contestId: contest.id, squadId: squads[0].id, entryNumber: 1 }));
      expect(found).not.toHaveProperty('squadName');
      expect(found.slots.map((slot) => slot.status)).toEqual(['SUBMITTED']);
      await expect(repos().entries.findById(randomUUID())).resolves.toBeNull();
    });
  });

  describe('PrismaContestEntryRepository.findToDeal (#3973)', () => {
    it('reads every entry of the contest with its slot rows and no squad name, leaving another contest\'s entries out', async () => {
      const { league, squads, event } = await createLeagueAndEvent();
      const contest = await createContest(league.id, [event.id], 'To deal', ContestStatus.OPEN, ContestType.RANDOM_DRAW);
      const other = await createContest(league.id, [event.id], 'Other', ContestStatus.OPEN, ContestType.RANDOM_DRAW);
      const first = await createEntry(contest.id, squads[0].id, 1, 'First');
      const second = await createEntry(contest.id, squads[1].id, 2, 'Second');
      await createEntry(other.id, squads[0].id, 1, 'Elsewhere');

      const dealt = await repos().entries.findToDeal(contest.id);

      expect(dealt.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
      expect(dealt.every((row) => !('squadName' in row) && row.slots.length === 1)).toBe(true);
    });

    it('reads the entries in the same statements for 2 entries and for 20', async () => {
      await expectSameStatementCount({
        seed: async (count) => {
          const { league, squads, event } = await createLeagueAndEvent();
          const contest = await createContest(league.id, [event.id], 'Deal scale', ContestStatus.OPEN, ContestType.RANDOM_DRAW);
          for (let index = 0; index < count; index += 1) await createEntry(contest.id, expectDefined(squads[index % squads.length]).id, index + 1, `Entry ${String(index)}`);
          return contest.id;
        },
        call: (contestId) => repos().entries.findToDeal(contestId),
        rowsShown: (rows) => rows.length,
      });
    });
  });

  describe('PrismaContestEntryRepository, a contest\'s entries for each reader', () => {
    /** A pick'em on two events with three entries made out of number order, two submitted on the first event and one on the later one. */
    async function entriesOnTwoEvents() {
      const { league, squads, event, suffix } = await createLeagueAndEvent();
      const later = await createLaterEvent(suffix);
      const contest = await createContest(league.id, [event.id, later.event.id], 'Entries', ContestStatus.ACTIVE, ContestType.PICK_EM);
      // Created out of order, so the order below is the adapter's, not insertion order.
      const second = await createEntry(contest.id, squads[1].id, 2, 'Second');
      const first = await createEntry(contest.id, squads[0].id, 1, 'First');
      const draft = await createEntry(contest.id, squads[1].id, 3, 'Draft');
      await submitEntryEvent(second.id, event.id, new Date());
      await submitEntryEvent(first.id, event.id, new Date());
      await submitEntryEvent(draft.id, later.event.id, new Date());
      return { squads, contest, event, later, suffix, first, second, draft };
    }

    it('lists the entries of a roster board by entry number with squad names, and reads one entry with its squad name', async () => {
      const { contest, suffix, first, second, draft } = await entriesOnTwoEvents();

      const all = await repos().entriesWithSquads.findOnRosterBoard(contest.id);
      const one = await repos().entriesWithSquads.findByIdWithSquad(second.id);

      expect(all.map((entry) => [entry.id, entry.squadName])).toEqual([
        [first.id, `Alpha ${suffix}`],
        [second.id, `Bravo ${suffix}`],
        [draft.id, `Bravo ${suffix}`],
      ]);
      expect(one).toEqual(expect.objectContaining({ id: second.id, entryNumber: 2, squadName: `Bravo ${suffix}` }));
      await expect(repos().entriesWithSquads.findByIdWithSquad(randomUUID())).resolves.toBeNull();
    });

    it('findSubmittedForSlot and findSubmittedOfSlot list only the entries that submitted the named covered slot, by entry number, leaving out one that submitted another; the board names each entry\'s squad and the settle does not', async () => {
      const { contest, event, later, suffix, first, second, draft } = await entriesOnTwoEvents();
      const [firstSlot, laterSlot] = [await entrySlotOf(contest.id, event.id), await entrySlotOf(contest.id, later.event.id)];

      const board = await repos().entriesWithSquads.findSubmittedForSlot(contest.id, firstSlot);
      const settled = await repos().entries.findSubmittedOfSlot(contest.id, firstSlot);

      expect(board.map((entry) => [entry.id, entry.squadName])).toEqual([[first.id, `Alpha ${suffix}`], [second.id, `Bravo ${suffix}`]]);
      expect(settled).toEqual(board.map(({ squadName: _squadName, ...entry }) => entry));
      expect((await repos().entriesWithSquads.findSubmittedForSlot(contest.id, laterSlot)).map((entry) => entry.id)).toEqual([draft.id]);
      expect((await repos().entries.findSubmittedOfSlot(contest.id, laterSlot)).map((entry) => entry.id)).toEqual([draft.id]);
    });

    it('findSubmitted, findSubmittedWithSquad and findSubmittedByContestsWithSquad list the entries that submitted any week by entry number, with their weeks\' statuses, leaving out one that submitted none; the two board reads name each entry\'s squad and the settle does not', async () => {
      const { contest, event, suffix, squads, first, second, draft } = await entriesOnTwoEvents();
      const idle = await createEntry(contest.id, squads[0].id, 2, 'Never submitted');
      const firstSlot = await entrySlotOf(contest.id, event.id);

      // An entry's weeks are a set: no read promises their order, so each side is compared in one order.
      const inSlotOrder = <Entry extends { slots: Array<{ contestSeasonSlotId: string }> }>(entries: Entry[]): Entry[] =>
        entries.map((entry) => ({ ...entry, slots: [...entry.slots].sort((a, b) => a.contestSeasonSlotId.localeCompare(b.contestSeasonSlotId)) }));

      const settled = await repos().entries.findSubmitted(contest.id);

      expect(settled.map((entry) => entry.id)).toEqual([first.id, second.id, draft.id]);
      expect(settled.map((entry) => entry.id)).not.toContain(idle.id);
      expect(settled.map((entry) => contestEntrySlotStatus(entry, firstSlot))).toEqual([ContestEntryStatus.SUBMITTED, ContestEntryStatus.SUBMITTED, ContestEntryStatus.DRAFT]);
      const board = await repos().entriesWithSquads.findSubmittedWithSquad(contest.id);
      expect(board.map((entry) => entry.squadName)).toEqual([`Alpha ${suffix}`, `Bravo ${suffix}`, `Bravo ${suffix}`]);
      expect(inSlotOrder(settled)).toEqual(inSlotOrder(board.map(({ squadName: _squadName, ...entry }) => entry)));
      const other = await createContest(contest.leagueId, event.id, 'Another board');
      const elsewhere = await createEntry(other.id, expectDefined(squads[0]).id, 1, 'Elsewhere');
      await submitEntryEvent(elsewhere.id, event.id, new Date());
      const boards = await repos().entriesWithSquads.findSubmittedByContestsWithSquad([contest.id, other.id]);
      expect(inSlotOrder(boards.filter((entry) => entry.contestId === contest.id))).toEqual(inSlotOrder(board));
      expect(boards.map((entry) => entry.contestId)).toEqual([contest.id, contest.id, contest.id, other.id].sort());
      expect(inSlotOrder(await repos().entriesWithSquads.findSubmittedByContestsWithSquad([contest.id]))).toEqual(inSlotOrder(board));
      await expect(repos().entriesWithSquads.findSubmittedByContestsWithSquad([])).resolves.toEqual([]);
    });

    it('findNamesByContest and findNamesByContestWithSquad list every entry by entry number with its number, name and team, the second with the team\'s name', async () => {
      const { contest, squads, suffix, first, second, draft } = await entriesOnTwoEvents();
      const [alpha, bravo] = squads;

      await expect(repos().entries.findNamesByContest(contest.id)).resolves.toEqual([
        { id: first.id, squadId: alpha.id, entryNumber: 1, name: 'First' },
        { id: second.id, squadId: bravo.id, entryNumber: 2, name: 'Second' },
        { id: draft.id, squadId: bravo.id, entryNumber: 3, name: 'Draft' },
      ]);
      await expect(repos().entriesWithSquads.findNamesByContestWithSquad(contest.id)).resolves.toEqual([
        { id: first.id, squadId: alpha.id, entryNumber: 1, name: 'First', squadName: `Alpha ${suffix}` },
        { id: second.id, squadId: bravo.id, entryNumber: 2, name: 'Second', squadName: `Bravo ${suffix}` },
        { id: draft.id, squadId: bravo.id, entryNumber: 3, name: 'Draft', squadName: `Bravo ${suffix}` },
      ]);
    });

    it('findToRemind lists every entry with its team and its status on each slot, and nothing it guessed or is called', async () => {
      const { contest, event, later, first, second, draft } = await entriesOnTwoEvents();
      const [firstSlot, laterSlot] = [await entrySlotOf(contest.id, event.id), await entrySlotOf(contest.id, later.event.id)];

      const reminded = await repos().entries.findToRemind(contest.id);

      const byId = new Map(reminded.map((entry) => [entry.id, entry]));
      expect([...byId.keys()].sort()).toEqual([first.id, second.id, draft.id].sort());
      expect(Object.keys(expectDefined(byId.get(first.id))).sort()).toEqual(['id', 'slots', 'squadId']);
      expect([first, draft].map(({ id }) => expectDefined(byId.get(id)).slots.filter((slot) => slot.status === ContestEntryStatus.SUBMITTED)))
        .toEqual([[{ contestSeasonSlotId: firstSlot, status: ContestEntryStatus.SUBMITTED }], [{ contestSeasonSlotId: laterSlot, status: ContestEntryStatus.SUBMITTED }]]);
    });
  });

  it('lists several contests\' entries in one read, by contest then entry number, counts each contest\'s entries with zero for one with none, and leaves out a contest not asked about', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const [one, two, empty, notAsked] = [
      await createContest(league.id, event.id, 'One'), await createContest(league.id, event.id, 'Two'),
      await createContest(league.id, event.id, 'Empty'), await createContest(league.id, event.id, 'Not asked'),
    ];
    const oneSecond = await createEntry(one.id, squads[1].id, 2, 'One second');
    const oneFirst = await createEntry(one.id, squads[0].id, 1, 'One first');
    const twoFirst = await createEntry(two.id, squads[0].id, 1, 'Two first');
    const elsewhere = await createEntry(notAsked.id, squads[0].id, 1, 'Elsewhere');
    for (const entry of [oneSecond, oneFirst, twoFirst, elsewhere]) await submitEntryEvent(entry.id, event.id, new Date());
    const asked = [one.id, two.id, empty.id];

    const entries = await repos().entriesWithSquads.findOnRosterBoards(asked);
    const counts = await repos().entries.countByContests(asked);

    const byContest = [...asked].sort();
    expect(entries.map((entry) => entry.id)).toEqual(byContest.flatMap((contestId) => (contestId === one.id ? [oneFirst.id, oneSecond.id] : contestId === two.id ? [twoFirst.id] : [])));
    expect(counts).toEqual(new Map([[one.id, 2], [two.id, 1], [empty.id, 0]]));
    await expect(repos().entriesWithSquads.findOnRosterBoards([])).resolves.toEqual([]);
  });

  it("finds the ids of a squad's entries in one contest only, drafts included, by entry number, leaving out its entries in other contests and other squads' (#1197)", async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Squad Entries');
    const otherContest = await createContest(league.id, event.id, 'Other Contest');
    // Created out of order, so the order below is the adapter's, not insertion order.
    const third = await createEntry(contest.id, squads[0].id, 3, 'Third');
    const first = await createEntry(contest.id, squads[0].id, 1, 'First');
    await createEntry(otherContest.id, squads[0].id, 2, 'Elsewhere');
    await createEntry(contest.id, squads[1].id, 2, 'Other Squad');

    await expect(repos().entries.findIdsByContestAndSquad(contest.id, squads[0].id)).resolves.toEqual([first.id, third.id]);
    await expect(repos().entries.findIdsByContestAndSquad(otherContest.id, squads[1].id)).resolves.toEqual([]);
  });

  it('answers whether an entry is a squad\'s own in a contest from that entry\'s row alone, no slot row (#4195)', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Own Entry');
    const own = await createEntry(contest.id, squads[0].id, 1, 'Own');
    const theirs = await createEntry(contest.id, squads[1].id, 1, 'Theirs');

    const { result, statements } = await recordStatements(() => repos().entries.isEntryOfSquad(own.id, contest.id, squads[0].id));

    expect(result).toBe(true);
    expect(statementCounts(statements)).toEqual([['SELECT contest_entries', 1]]);
    await expect(repos().entries.isEntryOfSquad(theirs.id, contest.id, squads[0].id)).resolves.toBe(false);
  });

  it("finds a squad's entries, drafts included and with its name, in the contests asked for only (#1197)", async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Asked For');
    const otherAsked = await createContest(league.id, event.id, 'Also Asked For');
    const notAsked = await createContest(league.id, event.id, 'Not Asked For');
    const second = await createEntry(contest.id, squads[0].id, 2, 'Second');
    const first = await createEntry(contest.id, squads[0].id, 1, 'First');
    const elsewhere = await createEntry(otherAsked.id, squads[0].id, 1, 'Elsewhere');
    await createEntry(notAsked.id, squads[0].id, 1, 'Not Asked');
    await createEntry(contest.id, squads[1].id, 1, 'Other Squad');

    const found = await repos().entries.findBySquadAndContests(squads[0].id, [contest.id, otherAsked.id]);

    expect(found.map((entry) => entry.id).sort()).toEqual([first.id, second.id, elsewhere.id].sort());
    // Within a contest, in entry-number order.
    expect(found.filter((entry) => entry.contestId === contest.id).map((entry) => entry.id)).toEqual([first.id, second.id]);
    expect(found.every((entry) => entry.squadId === squads[0].id)).toBe(true);
    expect(expectDefined(found.find((entry) => entry.id === first.id)).slots).toEqual([expect.objectContaining({ contestSeasonSlotId: await entrySlotOf(contest.id, event.id), status: 'DRAFT' })]);
    await expect(repos().entries.findBySquadAndContests(squads[0].id, [])).resolves.toEqual([]);
  });

  it('updates only the entry fields given, leaving the others and its event statuses as stored', async () => {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Entry Update');
    const created = await repos().entries.create({
      contestId: contest.id, squadId: squads[0].id, nameOf: () => 'Original', contestSeasonSlotIds: await entrySlotIdsOfContest(contest.id), tiebreakerValue: 270,
    }, { entriesPerContest: () => null, entriesPerSquad: null });
    const entry = created.status === 'created' ? created.entry : null;
    const stored = expectDefined(entry);
    await submitEntryEvent(stored.id, event.id, new Date());

    const updated = await asWriteRoute(() => repos().entries.edit(stored.id, { name: 'Renamed' }));

    expect(updated).toEqual(expect.objectContaining({ id: stored.id, name: 'Renamed' }));
    expect(await byEvent(updated)).toEqual([[event.id, 'SUBMITTED']]);
    // A roster entry's tiebreaker is kept on its one slot row.
    expect(updated.slots).toEqual([expect.objectContaining({ tiebreakerValue: 270 })]);
  });

  it('[leaves-others] PrismaContestEntryRepository.delete deletes one entry of an undrawn contest with its picks and leaves the contest\'s other entries and their picks', async () => {
    const { league, squads, event, field } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Entry Delete');
    const leaving = await createEntry(contest.id, squads[0].id, 1, 'Leaving');
    const staying = await createEntry(contest.id, squads[1].id, 1, 'Staying');
    await getPrisma().contestEntryPick.createMany({ data: [leaving, staying].map((entry) => ({ entryId: entry.id, sportEventParticipantId: field[0].id })) });

    await expect(repos().entries.delete(leaving.id)).resolves.toEqual({ status: 'deleted' });

    expect((await repos().entries.findByContest(contest.id)).map((entry) => entry.id)).toEqual([staying.id]);
    await expect(getPrisma().contestEntrySlot.count({ where: { contestEntryId: leaving.id } })).resolves.toBe(0);
    await expect(getPrisma().contestEntryPick.count({ where: { entryId: { in: [leaving.id, staying.id] } } })).resolves.toBe(1);
  });
});


describe('StandingsEmailPositionRepository (#877, #3122)', () => {
  async function board() {
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Standings');
    const other = await createContest(league.id, event.id, 'Other Standings');
    const leader = await createEntry(contest.id, squads[0].id, 1, 'Leader');
    const unscored = await createEntry(contest.id, squads[1].id, 1, 'Unscored');
    const elsewhere = await createEntry(other.id, squads[0].id, 1, 'Elsewhere');
    return { contest, other, leader, unscored, elsewhere, positions: asWriteRouteCalls(integrationOwners().contests.standingsEmailPositions) };
  }

  it('records each entry\'s place and reads back only the contest\'s placed entries, an entry placed null having none, even when none is placed', async () => {
    const { contest, leader, unscored, positions } = await board();

    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map());
    await positions.record([{ contestEntryId: leader.id, position: 1 }, { contestEntryId: unscored.id, position: null }]);

    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map([[leader.id, 1]]));
    await positions.record([{ contestEntryId: leader.id, position: null }]);
    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map());
  });

  it('PrismaStandingsEmailPositionRepository.record replaces the places of a second standings email in two statements whatever the board\'s size, an entry no longer placed losing its place', async () => {
    const { contest, leader, unscored, positions } = await board();
    await positions.record([{ contestEntryId: leader.id, position: 1 }, { contestEntryId: unscored.id, position: 2 }]);

    const { statements } = await recordStatements(() => positions.record([{ contestEntryId: leader.id, position: null }, { contestEntryId: unscored.id, position: 1 }]));

    expectCountsWithin(statementCounts(statements), [
      ['DELETE contest_entry_standings_email_positions', 1],
      ['INSERT contest_entry_standings_email_positions', 1],
    ]);
    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map([[unscored.id, 1]]));
  });

  it('PrismaStandingsEmailPositionRepository.record leaves the entry\'s update time as it was, since a standings email changes nothing about the entry', async () => {
    const { leader, positions } = await board();

    await positions.record([{ contestEntryId: leader.id, position: 1 }]);
    await positions.record([{ contestEntryId: leader.id, position: 2 }]);

    // Entry receipts read the entry's update time; a standings email is not an update to it.
    const stored = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: leader.id } });
    expect(stored.updatedAt).toEqual(leader.updatedAt);
  });

  it('PrismaStandingsEmailPositionRepository.record finishes beside another record of the same entry running at once, the first one\'s place kept', async () => {
    const { contest, leader, positions } = await board();
    // The first record has placed the entry and not yet committed when the second one runs: the
    // second's delete finds no committed row, so its insert waits on the first's and then meets it.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let placed: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => { placed = resolve; });
    const first = getPrisma().$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await standingsEmailPositionHeldOpen(tx, { contestEntryId: leader.id, position: 1 });
      placed(pid);
      await released;
    }, { timeout: 30_000 });
    const firstPid = await holding;
    const second = positions.record([{ contestEntryId: leader.id, position: 2 }]);
    await waitUntilBlockedBy(getPrisma(), firstPid);
    release();

    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map([[leader.id, 1]]));
  });

  it('[leaves-others] PrismaStandingsEmailPositionRepository.record leaves another contest\'s places as they were, and an empty record writes nothing', async () => {
    const { contest, other, leader, elsewhere, positions } = await board();
    await positions.record([{ contestEntryId: elsewhere.id, position: 4 }]);

    await positions.record([{ contestEntryId: leader.id, position: 1 }]);
    const { statements } = await recordStatements(() => integrationOwners().contests.standingsEmailPositions.record([]));

    expect(statements).toEqual([]);
    await expect(positions.findByContest(contest.id)).resolves.toEqual(new Map([[leader.id, 1]]));
    await expect(positions.findByContest(other.id)).resolves.toEqual(new Map([[elsewhere.id, 4]]));
  });
});

/** A skipped email of `templateKey` about `about`, to `user` at the test's own address. */
function skippedEmail(templateKey: EmailMessageRecord['templateKey'], about: EmailSubject, user: string, suffix: string, links: Partial<EmailMessageRecord> = {}): EmailMessageRecord {
  return {
    templateKey,
    about,
    recipientEmail: `${user}-${suffix}@integration.test`,
    fromName: 'Contest Repo League',
    fromAddress: 'league@integration.test',
    status: 'SKIPPED',
    skipReason: 'OPTED_OUT',
    ...links,
  } as EmailMessageRecord;
}

describe('EmailMessageRepository.findTold (#877, #2418)', () => {
  it('answers, in the order asked, whether an email of the template is recorded about each subject, for anyone and in any state, and not for another contest or template', async () => {
    const { league, event, suffix } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Outbox');
    const other = await createContest(league.id, event.id, 'Other Outbox');
    const outbox = asWriteRouteCalls(integrationOwners().email.emailMessages);
    const afterEvent = (contestId: string): EmailSubject => ({ kind: EmailSubjectKind.CONTEST_EVENT, contestId, sportEventId: event.id });
    await outbox.record(skippedEmail('CONTEST_STANDINGS', afterEvent(contest.id), 'casey', suffix, { leagueId: league.id, contestId: contest.id }));

    await expect(outbox.findTold({ templateKey: 'CONTEST_STANDINGS', abouts: [afterEvent(other.id), afterEvent(contest.id)] })).resolves.toEqual([false, true]);
    await expect(outbox.findTold({ templateKey: 'CONTEST_NOT_OPEN', abouts: [{ kind: EmailSubjectKind.CONTEST, contestId: contest.id }] })).resolves.toEqual([false]);
    await expect(outbox.findTold({ templateKey: 'CONTEST_STANDINGS', abouts: [] })).resolves.toEqual([]);
  });
});

describe('EmailMessageRepository.findLeaguesTold (#893, #1169, #2418)', () => {
  it('lists, for each slot set asked about, each league with an email of the template about that whole set, whatever order its slots came in, and none for a larger set or the event notice\'s other stage', async () => {
    const first = await createLeagueAndEvent();
    const second = await createLeagueAndEvent();
    const third = await createLeagueAndEvent();
    const outbox = integrationOwners().email.emailMessages;
    const [slotA, slotB, slotC] = [randomUUID(), randomUUID(), randomUUID()];
    const aboutSet = (stage: EventNoticeStage, leagueId: string, ids: string[]): EmailSubject => ({ kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId, stage, seasonSlotIds: emailSlotSet(ids) });
    const record = (stage: EventNoticeStage, leagueId: string, ids: string[], user: string) =>
      outbox.record(skippedEmail('EVENT_NOTICE', aboutSet(stage, leagueId, ids), user, first.suffix, { leagueId }));
    await record(EventNoticeStage.COMING_UP, first.league.id, [slotA, slotB], 'casey');
    await record(EventNoticeStage.COMING_UP, first.league.id, [slotA, slotB], 'jordan');
    // The same set, its slots named the other way round.
    await record(EventNoticeStage.COMING_UP, second.league.id, [slotB, slotA], 'casey');
    await record(EventNoticeStage.COMING_UP, third.league.id, [slotA, slotB, slotC], 'casey');
    await record(EventNoticeStage.READY, third.league.id, [slotC], 'casey');
    const asked = (ids: string[], stage: EventNoticeStage = EventNoticeStage.COMING_UP) => ({ kind: EmailSubjectKind.LEAGUE_SLOT_SET, stage, seasonSlotIds: emailSlotSet(ids) }) as const;

    const { result, statements } = await recordStatements(() => outbox.findLeaguesTold({ templateKey: 'EVENT_NOTICE', abouts: [asked([slotA, slotB]), asked([slotC]), asked([slotA]), asked([slotC], EventNoticeStage.READY)] }));
    expect(result).toEqual([new Set([first.league.id, second.league.id]), new Set(), new Set(), new Set([third.league.id])]);
    expect(statements).toHaveLength(1);
    await expect(outbox.findLeaguesTold({ templateKey: 'EVENT_NOTICE', abouts: [asked([slotA, slotB], EventNoticeStage.READY)] })).resolves.toEqual([new Set()]);
    await expect(outbox.findLeaguesTold({ templateKey: 'EVENT_NOTICE', abouts: [] })).resolves.toEqual([]);
  });
});

/** A move of `sportEventId` told to `user`, recorded `minutesAgo` minutes ago: the move's subject row carries when it was told (#1735). */
async function toldMove(outbox: Pick<PrismaEmailMessageRepository, 'record'>, at: { leagueId: string; contestId: string; suffix: string }, sportEventId: string, startsAt: Date, user: string, minutesAgo: number) {
  const { message } = await outbox.record(skippedEmail(
    'CONTEST_EVENT_CHANGED',
    { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId: at.contestId, sportEventId, backgroundJobId: randomUUID(), startsAt },
    user,
    at.suffix,
    { leagueId: at.leagueId, contestId: at.contestId },
  ));
  await getPrisma().emailSubjectContestEventRescheduled.update({ where: { emailMessageId: message.id }, data: { createdAt: new Date(Date.now() - minutesAgo * 60_000) } });
}

/** A cancellation of `sportEventId` told to `user`: an event change, but no move to a new start. */
async function toldCancellation(outbox: Pick<PrismaEmailMessageRepository, 'record'>, at: { leagueId: string; contestId: string; suffix: string }, sportEventId: string, user: string) {
  await outbox.record(skippedEmail(
    'CONTEST_EVENT_CHANGED',
    { kind: EmailSubjectKind.CONTEST_EVENT_START, contestId: at.contestId, sportEventId, startsAt: new Date('2027-06-10T12:00:00.000Z') },
    user,
    at.suffix,
    { leagueId: at.leagueId, contestId: at.contestId },
  ));
}

describe('EmailMessageRepository.findEventsToldOfMoveSince (#1735)', () => {
  it('finds each event with a move email recorded since the moment, in any state, and none for a cancellation, an older move or an event not asked about', async () => {
    const first = await createLeagueAndEvent();
    const second = await createLeagueAndEvent();
    const third = await createLeagueAndEvent();
    const contest = await createContest(first.league.id, first.event.id, 'Moved');
    const outbox = asWriteRouteCalls(integrationOwners().email.emailMessages);
    const at = { leagueId: first.league.id, contestId: contest.id, suffix: first.suffix };
    const movedTo = new Date('2027-06-11T12:00:00.000Z');
    await toldMove(outbox, at, first.event.id, movedTo, 'casey', 0);
    await toldMove(outbox, at, first.event.id, movedTo, 'jordan', 0);
    await toldCancellation(outbox, at, second.event.id, 'casey');
    await toldMove(outbox, at, third.event.id, movedTo, 'casey', 5);
    const since = new Date(Date.now() - 60_000);
    const told = (sportEventIds: string[]) => outbox.findEventsToldOfMoveSince({ sportEventIds, since });

    await expect(told([first.event.id, second.event.id, third.event.id])).resolves.toEqual(new Set([first.event.id]));
    await expect(told([second.event.id])).resolves.toEqual(new Set());
    await expect(told([])).resolves.toEqual(new Set());
  });
});

describe('EmailMessageRepository.findLastToldStarts (#1735)', () => {
  it('reads the start each event\'s latest move email told, in one statement however many members were told, and none for an event only cancelled or not asked about', async () => {
    const first = await createLeagueAndEvent();
    const second = await createLeagueAndEvent();
    const third = await createLeagueAndEvent();
    const contest = await createContest(first.league.id, first.event.id, 'Moved twice');
    const outbox = integrationOwners().email.emailMessages;
    const at = { leagueId: first.league.id, contestId: contest.id, suffix: first.suffix };
    const earlier = new Date('2027-06-11T12:00:00.000Z');
    const later = new Date('2027-06-12T12:00:00.000Z');
    await toldMove(outbox, at, first.event.id, earlier, 'casey', 30);
    await toldMove(outbox, at, first.event.id, earlier, 'jordan', 30);
    await toldMove(outbox, at, first.event.id, later, 'casey', 10);
    await toldMove(outbox, at, first.event.id, later, 'jordan', 10);
    await toldCancellation(outbox, at, second.event.id, 'casey');

    const { result, statements } = await recordStatements(() => outbox.findLastToldStarts([first.event.id, second.event.id]));
    expect(result).toEqual(new Map([[first.event.id, later]]));
    expect(statements).toHaveLength(1);
    await expect(outbox.findLastToldStarts([third.event.id])).resolves.toEqual(new Map());
    await expect(outbox.findLastToldStarts([])).resolves.toEqual(new Map());
  });
});

describe('ContestEntryPickRepository — read-only', () => {
  it('reads picks in pick order, with their golfer and their event, only in the events asked for', async () => {
    const prisma = getPrisma();
    const { league, squads, event, field, suffix } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Picks');
    const [picked, empty] = await Promise.all([
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Picked' } }),
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[1].id, entryNumber: 1, name: 'Empty' } }),
    ]);
    const later = await prisma.contestEntryPick.create({
      data: {
        entryId: picked.id, sportEventParticipantId: field[1].id,
        pickedAt: new Date('2026-06-01T12:05:00.000Z'),
      },
    });
    const earlier = await prisma.contestEntryPick.create({
      data: {
        entryId: picked.id, sportEventParticipantId: field[0].id,
        pickedAt: new Date('2026-06-01T12:00:00.000Z'),
      },
    });

    const picks = await repos().rosterPicks.findByEntriesAndEvents([picked.id, empty.id], [event.id], RosterPickPool.EVENT_FIELD);
    const withParticipant = await repos().rosterPicks.findByEntriesWithParticipant([picked.id], [event.id]);

    expect(picks.map((pick) => [pick.id, pick.sportEventId])).toEqual([
      [earlier.id, event.id],
      [later.id, event.id],
    ]);
    // Only the events asked for (#1162): the entry's picks are all in `event`, so another reads none.
    await expect(repos().rosterPicks.findByEntriesAndEvents([picked.id], [randomUUID()], RosterPickPool.EVENT_FIELD)).resolves.toEqual([]);
    expect(withParticipant.map((pick) => pick.participant)).toEqual([
      {
        participantId: field[0].participantId,
        participantName: `Golfer One ${suffix}`,
      },
      {
        participantId: field[1].participantId,
        participantName: `Golfer Two ${suffix}`,
      },
    ]);
    // Each pick names the event its field row belongs to (#713).
    expect(withParticipant.map((pick) => pick.sportEventId)).toEqual([event.id, event.id]);
    await expect(repos().rosterPicks.findByEntriesAndEvents([], [event.id], RosterPickPool.EVENT_FIELD)).resolves.toEqual([]);
  });

  /** One entry of a two-event contest, with a pick in each event. */
  async function seasonPicks() {
    const prisma = getPrisma();
    const { league, squads, event, field, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, later.event.id], 'Season Picks');
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Season' } });
    const first = await prisma.contestEntryPick.create({
      data: { entryId: entry.id, sportEventParticipantId: field[0].id, pickedAt: new Date('2026-06-01T12:00:00.000Z') },
    });
    const second = await prisma.contestEntryPick.create({
      data: { entryId: entry.id, sportEventParticipantId: later.field[0].id, pickedAt: new Date('2026-07-01T12:00:00.000Z') },
    });
    return { event, later, entry, first, second };
  }

  it('[event-field] findByEntriesInEvent reads only the named event\'s field-row picks, leaving out the other event\'s, and the Season-team table holds none of them (#1196, #3973)', async () => {
    const { event, later, entry, first, second } = await seasonPicks();

    const inFirst = await repos().rosterPicks.findByEntriesInEvent([entry.id], event.id, RosterPickPool.EVENT_FIELD);
    const inLater = await repos().rosterPicks.findByEntriesInEvent([entry.id], later.event.id, RosterPickPool.EVENT_FIELD);

    expect(inFirst.map((pick) => [pick.id, pick.sportEventId])).toEqual([[first.id, event.id]]);
    expect(inLater.map((pick) => [pick.id, pick.sportEventId])).toEqual([[second.id, later.event.id]]);
    await expect(repos().rosterPicks.findByEntriesInEvent([entry.id], event.id, RosterPickPool.SEASON_TEAMS)).resolves.toEqual([]);
  });

  it('findByEntriesWithParticipant reads the picks of every event of the contest (#1196)', async () => {
    const { event, later, entry, first, second } = await seasonPicks();

    const all = await repos().rosterPicks.findByEntriesWithParticipant([entry.id], [event.id, later.event.id]);

    expect(all.map((pick) => pick.id)).toEqual([first.id, second.id]);
  });

  it('[event-field] countByEntriesInEvent counts each entry\'s picks in the named event only, leaving an entry with none there out (#3973)', async () => {
    const { event, later, entry } = await seasonPicks();
    const other = await getPrisma().contestEntry.create({ data: { contestId: entry.contestId, squadId: entry.squadId, entryNumber: 2, name: 'Other' } });

    await expect(repos().picks.countByEntriesInEvent([entry.id, other.id], event.id, RosterPickPool.EVENT_FIELD)).resolves.toEqual(new Map([[entry.id, 1]]));
    await expect(repos().picks.countByEntriesInEvent([entry.id], later.event.id, RosterPickPool.EVENT_FIELD)).resolves.toEqual(new Map([[entry.id, 1]]));
    await expect(repos().picks.countByEntriesInEvent([], event.id, RosterPickPool.EVENT_FIELD)).resolves.toEqual(new Map());
  });

  it('has no write method, so ContestEntryPickService stays the only way a pick is inserted or deleted (plans/117 §7.1)', () => {
    const port = repos().picks;
    for (const write of ['create', 'createMany', 'upsert', 'update', 'delete']) {
      expect(Reflect.get(port, write)).toBeUndefined();
    }
  });
});

describe('ContestEntryStandingRepository', () => {
  async function twoEntries(name = 'Standings') {
    const prisma = getPrisma();
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, name);
    const [ranked, unranked] = await Promise.all([
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Ranked' } }),
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[1].id, entryNumber: 1, name: 'Unranked' } }),
    ]);
    const settledAt = new Date('2026-06-07T22:00:00.000Z');
    const base = {
      contestId: contest.id,
      asOf: new Date('2026-06-07T21:00:00.000Z'),
      settledAt,
      correctPickCount: null,
      survivor: null,
      bracket: null,
    };
    return { contest, event, ranked, unranked, settledAt, base };
  }

  it('writes each entry\'s standing with its settled total, overwrites it in place on a re-settle, and reads unranked entries last', async () => {
    const prisma = getPrisma();
    const { contest, ranked, unranked, settledAt, base } = await twoEntries();
    await repos().standings.upsertMany(contest.id, [
      { ...base, contestEntryId: unranked.id, position: null, displayPosition: null, scoredPickCount: 0, totalScore: null },
      { ...base, contestEntryId: ranked.id, position: 2, displayPosition: '2', scoredPickCount: 2, totalScore: -1 },
    ]);
    const firstIds = await repos().standings.findByContest(contest.id);

    // A re-settle overwrites the entry's row, keeping its id, rather than adding a second one.
    await repos().standings.upsertMany(contest.id, [
      { ...base, contestEntryId: ranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -4 },
    ]);

    const standings = await repos().standings.findByContest(contest.id);
    expect(standings.map((standing) => [standing.contestEntryId, standing.position, standing.displayPosition, standing.totalScore]))
      .toEqual([
        [ranked.id, 1, '1', -4],
        [unranked.id, null, null, null],
      ]);
    expect(standings[0]).toEqual(expect.objectContaining({ scoredPickCount: 2, correctPickCount: null, settledAt }));
    expect(new Map(standings.map((standing) => [standing.contestEntryId, standing.id])))
      .toEqual(new Map(firstIds.map((standing) => [standing.contestEntryId, standing.id])));
    await expect(prisma.contestEntryStanding.count({ where: { contestId: contest.id } })).resolves.toBe(2);
  });

  it('reads entries sharing a place in entry id order, whatever order they were written in, with unranked entries last', async () => {
    const prisma = getPrisma();
    const { contest, ranked, unranked, base } = await twoEntries('Shared place');
    const third = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: ranked.squadId, entryNumber: 2, name: 'Also first' } });
    const [lower, higher] = [ranked.id, third.id].sort();
    await repos().standings.upsertMany(contest.id, [
      { ...base, contestEntryId: unranked.id, position: null, displayPosition: null, scoredPickCount: 0, totalScore: null },
      { ...base, contestEntryId: higher, position: 1, displayPosition: 'T1', scoredPickCount: 1, totalScore: 3 },
      { ...base, contestEntryId: lower, position: 1, displayPosition: 'T1', scoredPickCount: 1, totalScore: 3 },
    ]);

    const standings = await repos().standings.findByContest(contest.id);

    expect(standings.map((standing) => standing.contestEntryId)).toEqual([lower, higher, unranked.id]);
  });

  it('leaves a standing that a re-settle does not change unwritten, so its row is not touched', async () => {
    const prisma = getPrisma();
    const { contest, ranked, unranked, base } = await twoEntries('Unchanged');
    const writes = [
      { ...base, contestEntryId: ranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -4 },
      { ...base, contestEntryId: unranked.id, position: 2, displayPosition: '2', scoredPickCount: 1, totalScore: 3 },
    ];
    await asWriteRoute(() => repos().standings.upsertMany(contest.id, writes));
    const before = await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id } });

    await repos().standings.upsertMany(contest.id, [
      { ...writes[0], asOf: new Date(writes[0].asOf.getTime()), settledAt: new Date(writes[0].settledAt.getTime()) },
      { ...writes[1], totalScore: 5 },
    ]);

    const after = new Map((await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id } })).map((row) => [row.contestEntryId, row]));
    const updatedAt = (entryId: string, rows: Map<string, { updatedAt: Date }>) => rows.get(entryId)?.updatedAt.getTime();
    const beforeById = new Map(before.map((row) => [row.contestEntryId, row]));
    expect(updatedAt(ranked.id, after)).toBe(updatedAt(ranked.id, beforeById));
    expect(after.get(unranked.id)?.totalScore).toBe(5);
    expect(updatedAt(unranked.id, after)).toBeGreaterThan(updatedAt(unranked.id, beforeById) ?? 0);
  });

  it('writes none of a contest\'s standings when one of them cannot be written', async () => {
    const prisma = getPrisma();
    const { contest, ranked, unranked, base } = await twoEntries('All or none');
    await repos().standings.upsertMany(contest.id, [
      { ...base, contestEntryId: ranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -4 },
    ]);

    await expect(repos().standings.upsertMany(contest.id, [
      { ...base, contestEntryId: ranked.id, position: 2, displayPosition: '2', scoredPickCount: 2, totalScore: -1 },
      { ...base, contestEntryId: unranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -6 },
      { ...base, contestEntryId: randomUUID(), position: 3, displayPosition: '3', scoredPickCount: 0, totalScore: null },
    ])).rejects.toThrow();

    const rows = await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id } });
    expect(rows.map((row) => [row.contestEntryId, row.position, row.totalScore])).toEqual([[ranked.id, 1, -4]]);
  });

  it('costs the same statements to settle 2 entries as 5, and only the reads of the standings and their champion picks to re-settle them unchanged', async () => {
    const prisma = getPrisma();
    const { league, squads, event } = await createLeagueAndEvent();
    const settle = async (entries: number) => {
      const contest = await createContest(league.id, event.id, `Statements ${String(entries)}`);
      const rows = await Promise.all(Array.from({ length: entries }, (_, index) => prisma.contestEntry.create({
        data: { contestId: contest.id, squadId: squads[0].id, entryNumber: index + 1, name: `Entry ${String(index + 1)}` },
      })));
      const writes = rows.map((entry, index) => ({
        contestId: contest.id,
        contestEntryId: entry.id,
        position: index + 1,
        displayPosition: String(index + 1),
        scoredPickCount: 2, correctPickCount: null, survivor: null, bracket: null,
        asOf: new Date('2026-06-07T21:00:00.000Z'),
        settledAt: new Date('2026-06-07T22:00:00.000Z'),
        totalScore: index,
      }));
      const first = await recordStatements(() => asWriteRoute(() => repos().standings.upsertMany(contest.id, writes)));
      const again = await recordStatements(() => asWriteRoute(() => repos().standings.upsertMany(contest.id, writes)));
      // An insert's VALUES list grows with its rows, so a statement is compared by its kind and table.
      const kinds = (statements: readonly { sql: string }[]) => statements.map(({ sql }) => statementShape(sql).split(' (')[0].split(' WHERE')[0]
        .replace(/^SELECT .* FROM /, 'SELECT FROM '));
      return { first: kinds(first.statements), again: kinds(again.statements) };
    };

    const two = await settle(2);
    const five = await settle(5);

    // The stored standings, then their champion picks (#3969) once there are standings to have one.
    const read = ['SELECT FROM "public"."contest_entry_standings"', 'SELECT FROM "public"."contest_entry_bracket_standings"'];
    // Each settle is one write route's unit of work: its transaction, its lock limit, then the repository's own statements.
    expect(two.first).toEqual(['BEGIN', LOCK_LIMIT, read[0], 'INSERT INTO "public"."contest_entry_standings"', 'COMMIT']);
    expect(five.first).toEqual(two.first);
    expect(two.again).toEqual(['BEGIN', LOCK_LIMIT, ...read, 'COMMIT']);
    expect(five.again).toEqual(two.again);
  });

  it('lets two settlements of the same contest at once both finish, the second finding the first one\'s standings', async () => {
    const { contest, ranked, unranked, base } = await twoEntries('At once');
    const writes = [
      { ...base, contestEntryId: ranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -4 },
      { ...base, contestEntryId: unranked.id, position: 2, displayPosition: '2', scoredPickCount: 2, totalScore: 1 },
    ];

    // Both settlements read the stored standings before either writes: each waits for the other's read.
    const prisma = getAppPrisma();
    let arrived = 0;
    let bothRead: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => { bothRead = resolve; });
    const racing = new Proxy(prisma, {
      get: (target, key, receiver) => key !== 'contestEntryStanding' ? Reflect.get(target, key, receiver) as unknown : {
        ...target.contestEntryStanding,
        findMany: async (args: Parameters<typeof target.contestEntryStanding.findMany>[0]) => {
          const rows = await target.contestEntryStanding.findMany(args);
          arrived += 1;
          if (arrived === 2) bothRead();
          await barrier;
          return rows;
        },
        update: target.contestEntryStanding.update.bind(target.contestEntryStanding),
        createMany: target.contestEntryStanding.createMany.bind(target.contestEntryStanding),
      },
    });
    const settlement = integrationOwners(racing).contests.contestEntryStandings;

    await asWriteRoute(() => Promise.all([settlement.upsertMany(contest.id, writes), settlement.upsertMany(contest.id, writes)]));

    const standings = await repos().standings.findByContest(contest.id);
    expect(standings.map((standing) => [standing.contestEntryId, standing.position])).toEqual([[ranked.id, 1], [unranked.id, 2]]);
  });

  it('refuses a standing of another contest, writing nothing', async () => {
    const { contest, ranked, base } = await twoEntries('Wrong contest');

    await expect(repos().standings.upsertMany(randomUUID(), [
      { ...base, contestEntryId: ranked.id, position: 1, displayPosition: '1', scoredPickCount: 2, totalScore: -4 },
    ])).rejects.toThrow(/written with contest/);
    await expect(repos().standings.findByContest(contest.id)).resolves.toEqual([]);
  });
});

describe('ContestEntrySlotStandingRepository', () => {
  it('writes each entry\'s slot standing, overwrites it in place on a re-settle, and keeps another slot\'s standing apart', async () => {
    const prisma = getPrisma();
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const { event: second } = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, second.id], 'Slot standings');
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Weekly' } });
    const firstSlot = await standingSlotOfEventRow(prisma, contest.id, event.id);
    const secondSlot = await standingSlotOfEventRow(prisma, contest.id, second.id);
    const write = {
      contestId: contest.id,
      contestEntryId: entry.id,
      position: 2,
      displayPosition: '2',
      scoredPickCount: 16, correctPickCount: null, survivor: null, rosterPicks: null,
      asOf: new Date('2026-06-07T21:00:00.000Z'),
      settledAt: new Date('2026-06-07T22:00:00.000Z'),
      totalScore: 9,
    };
    await asWriteRoute(() => repos().slotStandings.upsertMany(contest.id, [firstSlot, secondSlot], [{ ...write, contestSeasonSlotId: firstSlot }, { ...write, contestSeasonSlotId: secondSlot, totalScore: 11 }], []));
    const [first] = await prisma.contestEntrySlotStanding.findMany({ where: { contestId: contest.id, contestSeasonSlotId: firstSlot } });

    await repos().slotStandings.upsertMany(contest.id, [firstSlot], [{ ...write, contestSeasonSlotId: firstSlot, position: 1, displayPosition: '1', totalScore: 12 }], []);

    const rows = await repos().slotStandings.findByContest(contest.id);
    expect(rows.map((row) => [row.contestSeasonSlotId, row.position, row.totalScore]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))))
      .toEqual([[firstSlot, 1, 12], [secondSlot, 2, 11]].sort((left, right) => String(left[0]).localeCompare(String(right[0]))));
    expect(rows.find((row) => row.contestSeasonSlotId === firstSlot)?.id).toBe(expectDefined(first).id);
  });

  /** A contest over `slots` events with one entry holding a settled standing of 9 on each. */
  async function seedSettledSlots(slots: number, survivor: ContestEntrySlotStandingWrite['survivor'] = null): Promise<{ contestId: string; entryId: string; slotIds: string[] }> {
    const prisma = getPrisma();
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const eventIds = [event.id];
    for (let index = 1; index < slots; index += 1) {
      const start = new Date(Date.UTC(2026, 6, 16 + index * 7, 12));
      eventIds.push((await createLaterEvent(`${suffix}-${String(index)}`, start)).event.id);
    }
    const contest = await createContest(league.id, eventIds, 'Running total');
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Season long' } });
    const slotIds: string[] = [];
    for (const eventId of eventIds) slotIds.push(await standingSlotOfEventRow(prisma, contest.id, eventId));
    await asWriteRoute(() => repos().slotStandings.upsertMany(contest.id, slotIds, slotIds.map((contestSeasonSlotId) => ({
      contestId: contest.id,
      contestEntryId: entry.id,
      contestSeasonSlotId,
      position: 1,
      displayPosition: '1',
      scoredPickCount: 16, correctPickCount: 10, survivor, rosterPicks: null,
      asOf: new Date('2026-06-07T21:00:00.000Z'),
      settledAt: new Date('2026-06-07T22:00:00.000Z'),
      totalScore: 9,
    })), []));
    return { contestId: contest.id, entryId: entry.id, slotIds };
  }

  it('sumByEntryOfContest totals an entry\'s settled slots in one statement on slot standings alone, reading no pick, game or prediction (#4098)', async () => {
    const { contestId, entryId, slotIds } = await seedSettledSlots(3);

    const { result, statements } = await recordStatements(() => repos().slotStandings.sumByEntryOfContest(contestId, slotIds));
    const twoSlots = await repos().slotStandings.sumByEntryOfContest(contestId, slotIds.slice(0, 2));

    expect(statementCounts(statements)).toEqual([['SELECT contest_entry_slot_standings', 1]]);
    expect(statements.map(({ sql }) => sql).join()).not.toMatch(/JOIN|"contest_entry_slot_(picks|game)|"sport_event|"contest_entries"/);
    expect(result).toEqual([{ contestEntryId: entryId, totalScore: 27, scoredPickCount: 48, correctPickCount: 30, asOf: new Date('2026-06-07T21:00:00.000Z') }]);
    // Only the slots named are totalled.
    expect(twoSlots.map((total) => total.totalScore)).toEqual([18]);
  });

  it('findSettledSurvivorWeeks reads 18 saved weeks in the same one statement as 2, of the saved survivor rows and their standings alone: no game, pick or prediction (#4098)', async () => {
    const survived = { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0 };
    const readFor = async (slots: number) => {
      const { entryId } = await seedSettledSlots(slots, survived);
      const { result, statements } = await recordStatements(() => repos().slotStandings.findSettledSurvivorWeeks([entryId]));
      return { weeks: result.length, shape: statementCounts(statements), sql: statements.map(({ sql }) => sql).join() };
    };

    const [few, many] = [await readFor(2), await readFor(18)];

    expect([few.weeks, many.weeks]).toEqual([2, 18]);
    expect(many.shape).toEqual(few.shape);
    expect(few.shape).toEqual([['SELECT contest_entry_slot_survivor_standings', 1]]);
    expect(many.sql).not.toMatch(/"sport_event|"contest_entry_round_match_predictions"|"contest_entry_pick_results"|"contest_entries"/);
  });

  it('findOfContestInSlots reads the named settled slot in one statement that names it, whatever the contest\'s other settled slots (#4098)', async () => {
    const { contestId, entryId } = await seedSettledSlots(3);
    const [slot] = await getPrisma().contestEntrySlotStanding.findMany({ where: { contestId }, select: { contestSeasonSlotId: true }, take: 1 });
    const slotId = expectDefined(slot).contestSeasonSlotId;

    const { result, statements } = await recordStatements(() => repos().slotStandings.findOfContestInSlots(contestId, [slotId]));

    expect(statementCounts(statements)).toEqual([['SELECT contest_entry_slot_standings', 1]]);
    expect(statements.map(({ sql }) => sql).join()).toMatch(/"contest_season_slot_id" (=|IN) /);
    expect(result.map((row) => [row.contestEntryId, row.contestSeasonSlotId, row.totalScore])).toEqual([[entryId, slotId, 9]]);
  });

  it('sumByEntryOfContest reads a contest of 18 settled slots in the same statements as one of 2 (#4098)', async () => {
    const statementsFor = async (slots: number) => {
      const { contestId, slotIds } = await seedSettledSlots(slots);
      const { result, statements } = await recordStatements(() => repos().slotStandings.sumByEntryOfContest(contestId, slotIds));
      return { total: result[0]?.totalScore, shape: statementCounts(statements) };
    };

    const [few, many] = [await statementsFor(2), await statementsFor(18)];

    expect([few.total, many.total]).toEqual([18, 162]);
    expect(many.shape).toEqual(few.shape);
  });

  it('reads a slot\'s standings best place first, entries sharing a place in entry id order, whatever order they were written in', async () => {
    const prisma = getPrisma();
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Slot order');
    const entries = await Promise.all([1, 2, 3].map((entryNumber) => prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber, name: `Entry ${entryNumber}` } })));
    const [second, lower, higher] = entries.map((entry) => entry.id).sort();
    const slot = await standingSlotOfEventRow(prisma, contest.id, event.id);
    const write = (contestEntryId: string, position: number) => ({
      contestId: contest.id, contestEntryId, contestSeasonSlotId: slot, position, displayPosition: String(position), scoredPickCount: 1,
      correctPickCount: null, asOf: new Date('2026-06-07T21:00:00.000Z'), settledAt: new Date('2026-06-07T22:00:00.000Z'), totalScore: 10 - position, survivor: null, rosterPicks: null,
    });
    await asWriteRoute(() => repos().slotStandings.upsertMany(contest.id, [slot], [write(second, 2), write(higher, 1), write(lower, 1)], []));

    const rows = await repos().slotStandings.findByContests([contest.id]);

    expect(rows.map((row) => [row.contestEntryId, row.position])).toEqual([[lower, 1], [higher, 1], [second, 2]]);
  });

  it('drops an entry\'s standing in a slot when a re-settle of that slot leaves the entry out, keeping its standing in another slot', async () => {
    const prisma = getPrisma();
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const { event: second } = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, second.id], 'Corrected week');
    const [kept, dropped] = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: index + 1, name: `Weekly ${String(index + 1)}` } })));
    const firstSlot = await standingSlotOfEventRow(prisma, contest.id, event.id);
    const secondSlot = await standingSlotOfEventRow(prisma, contest.id, second.id);
    const write = (contestEntryId: string, contestSeasonSlotId: string, position: number) => ({
      contestId: contest.id, contestEntryId, contestSeasonSlotId, position, displayPosition: String(position), scoredPickCount: 4, correctPickCount: null, survivor: null, rosterPicks: null,
      asOf: new Date('2026-06-07T21:00:00.000Z'), settledAt: new Date('2026-06-07T22:00:00.000Z'), totalScore: 10 - position,
    });
    await asWriteRoute(() => repos().slotStandings.upsertMany(contest.id, [firstSlot, secondSlot], [write(kept.id, firstSlot, 1), write(dropped.id, firstSlot, 2), write(dropped.id, secondSlot, 1)], []));

    // A corrected result puts the second entry out before the first week.
    await repos().slotStandings.upsertMany(contest.id, [firstSlot], [write(kept.id, firstSlot, 1)], []);

    const rows = await prisma.contestEntrySlotStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, contestSeasonSlotId: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { contestEntryId: kept.id, contestSeasonSlotId: firstSlot },
      { contestEntryId: dropped.id, contestSeasonSlotId: secondSlot },
    ]));
    expect(rows).toHaveLength(2);
  });

  it('writes the jobs passed with the standings, also when no row changed or none is written, so a settled event\'s board rebuild is never lost (#1973)', async () => {
    const prisma = getPrisma();
    const { league, squads, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Rebuild with standings');
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squads[0].id, entryNumber: 1, name: 'Weekly' } });
    const write = {
      contestId: contest.id,
      contestEntryId: entry.id,
      contestSeasonSlotId: await standingSlotOfEventRow(prisma, contest.id, event.id),
      position: 1,
      displayPosition: '1',
      scoredPickCount: 4, correctPickCount: null, survivor: null, rosterPicks: null,
      asOf: new Date('2026-06-07T21:00:00.000Z'),
      settledAt: new Date('2026-06-07T22:00:00.000Z'),
      totalScore: 7,
    };
    const rebuild = eventLiveStandingsJob(event.id, TEST_JOB_START);
    const rebuilds = () => prisma.backgroundJob.findMany({ where: { dedupeKey: rebuild.dedupeKey } });

    await asWriteRoute(() => repos().slotStandings.upsertMany(contest.id, [write.contestSeasonSlotId], [write], [rebuild]));
    const [written] = await rebuilds();
    expect(written).toMatchObject({ type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, payload: { sportEventId: event.id } });
    await expect(prisma.contestEntrySlotStanding.count({ where: { contestId: contest.id } })).resolves.toBe(1);

    await prisma.backgroundJob.deleteMany({ where: { dedupeKey: rebuild.dedupeKey } });
    await repos().slotStandings.upsertMany(contest.id, [write.contestSeasonSlotId], [write], [rebuild]);
    await expect(rebuilds()).resolves.toHaveLength(1);

    await prisma.backgroundJob.deleteMany({ where: { dedupeKey: rebuild.dedupeKey } });
    await repos().slotStandings.upsertMany(contest.id, [], [], [rebuild]);
    await expect(rebuilds()).resolves.toHaveLength(1);
  });

  it('names the asked slots holding standings, once each however many entries, leaving out a contest\'s other slots and slots not asked about', async () => {
    const prisma = getPrisma();
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const { event: other } = await createLaterEvent(suffix);
    const settledHere = await createContest(league.id, event.id, 'Settled here');
    const settledElsewhere = await createContest(league.id, [event.id, other.id], 'Settled elsewhere');
    const notAsked = await createContest(league.id, event.id, 'Not asked');
    const write = {
      position: 1,
      displayPosition: '1',
      scoredPickCount: 2, correctPickCount: null, survivor: null, rosterPicks: null,
      asOf: new Date('2026-06-07T21:00:00.000Z'),
      settledAt: new Date('2026-06-07T22:00:00.000Z'),
      totalScore: 3,
    };
    const settleOn = async (contestId: string, sportEventId: string, entries: number) => {
      const contestSeasonSlotId = await standingSlotOfEventRow(prisma, contestId, sportEventId);
      const rows = await Promise.all(Array.from({ length: entries }, (_, index) => prisma.contestEntry.create({
        data: { contestId, squadId: squads[index % 2].id, entryNumber: index + 1, name: `Entry ${String(index + 1)}` },
      })));
      await asWriteRoute(() => repos().slotStandings.upsertMany(contestId, [contestSeasonSlotId], rows.map((entry) => ({ ...write, contestId, contestEntryId: entry.id, contestSeasonSlotId })), []));
      return contestSeasonSlotId;
    };
    const here = await settleOn(settledHere.id, event.id, 3);
    await settleOn(settledElsewhere.id, other.id, 1);
    await settleOn(notAsked.id, event.id, 1);
    const asked = [
      { contestId: settledHere.id, contestSeasonSlotId: here },
      { contestId: settledElsewhere.id, contestSeasonSlotId: await standingSlotOfEventRow(prisma, settledElsewhere.id, event.id) },
    ];

    const settled = await repos().slotStandings.findSlotsSettled(asked);

    expect([...settled]).toEqual([here]);
    await expect(repos().slotStandings.findSlotsSettled([])).resolves.toEqual(new Set());
  });
});

describe('What settlement saves of a survivor contest and a slot\'s tiebreaker (#3969)', () => {
  const AS_OF = new Date('2026-06-07T21:00:00.000Z');
  const SETTLED = new Date('2026-06-07T22:00:00.000Z');

  async function twoWeeks(name: string) {
    const prisma = getPrisma();
    const { league, squads, event, suffix } = await createLeagueAndEvent();
    const { event: second } = await createLaterEvent(suffix);
    const contest = await createContest(league.id, [event.id, second.id], name);
    const [alive, out] = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: index + 1, name: `Survivor ${String(index + 1)}` } })));
    const firstSlot = await standingSlotOfEventRow(prisma, contest.id, event.id);
    const secondSlot = await standingSlotOfEventRow(prisma, contest.id, second.id);
    const base = { contestId: contest.id, displayPosition: '1', position: 1, scoredPickCount: 1, asOf: AS_OF, settledAt: SETTLED };
    return { contest, alive: expectDefined(alive), out: expectDefined(out), firstSlot, secondSlot, base };
  }

  /** Each slot standing's correct pick count and its saved survivor week row, read straight from the tables (no standings read returns the rows). */
  async function savedSurvivorWeeks(contestId: string) {
    const rows = await getPrisma().contestEntrySlotStanding.findMany({ where: { contestId }, select: { contestEntryId: true, contestSeasonSlotId: true, correctPickCount: true, survivorWeek: { select: { outcome: true, cause: true, livesLost: true } } } });
    return rows.map(({ survivorWeek, ...row }) => ({ ...row, survivor: survivorWeek }));
  }

  /** Each contest standing's correct pick count and its saved survivor season row, read straight from the tables. */
  async function savedSurvivorSeasons(contestId: string) {
    const rows = await getPrisma().contestEntryStanding.findMany({ where: { contestId }, select: { contestEntryId: true, correctPickCount: true, survivor: { select: { weeksSurvived: true, outContestSeasonSlotId: true } } } });
    return rows;
  }

  it('[leaves-others] ContestEntrySlotStandingRepository.upsertMany writes a survivor week\'s outcome, cause and lives lost with its slot standing, and replaces them whole on a re-settle of the slot, keeping another slot\'s', async () => {
    const { contest, alive, out, firstSlot, secondSlot, base } = await twoWeeks('Survivor weeks');
    const week = (contestEntryId: string, contestSeasonSlotId: string, survivor: SurvivorSettledWeek) =>
      ({ ...base, contestEntryId, contestSeasonSlotId, correctPickCount: survivor.outcome === SurvivorWeekOutcome.SURVIVED ? 1 : 0, totalScore: survivor.outcome === SurvivorWeekOutcome.SURVIVED ? 1 : 0, survivor, rosterPicks: null });
    const survived = { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0 } as const;
    await repos().slotStandings.upsertMany(contest.id, [firstSlot, secondSlot], [week(alive.id, firstSlot, survived), week(out.id, firstSlot, survived), week(alive.id, secondSlot, survived)], []);

    // The re-settle of week 1 puts the second entry out there with no pick.
    await repos().slotStandings.upsertMany(contest.id, [firstSlot], [week(alive.id, firstSlot, survived), week(out.id, firstSlot, { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK, livesLost: 1 })], []);

    const rows = await savedSurvivorWeeks(contest.id);
    const weekOf = (row: (typeof rows)[number]) => (row.contestSeasonSlotId === firstSlot ? 'week 1' : 'week 2');
    expect(Object.fromEntries(rows.map((row) => [`${weekOf(row)} ${row.contestEntryId}`, [row.correctPickCount, row.survivor]]))).toEqual({
      [`week 1 ${alive.id}`]: [1, survived],
      [`week 1 ${out.id}`]: [0, { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK, livesLost: 1 }],
      [`week 2 ${alive.id}`]: [1, survived],
    });
  });

  it('[leaves-others] ContestEntryStandingRepository.upsertMany writes a survivor entry\'s weeks survived and week out with its contest standing, replaces them on a re-settle, and leaves another contest\'s alone', async () => {
    const { contest, alive, out, firstSlot, base } = await twoWeeks('Survivor season');
    const standing = (contestEntryId: string, survivor: SurvivorSettledSeason) => ({ ...base, contestEntryId, correctPickCount: survivor.weeksSurvived, totalScore: survivor.weeksSurvived, survivor, bracket: null });
    const other = await twoWeeks('Other survivor season');
    const otherSeason = { weeksSurvived: 1, outContestSeasonSlotId: other.secondSlot };
    await repos().standings.upsertMany(other.contest.id, [{ ...other.base, contestEntryId: other.alive.id, correctPickCount: 1, totalScore: 1, survivor: otherSeason, bracket: null }]);
    await repos().standings.upsertMany(contest.id, [standing(alive.id, { weeksSurvived: 2, outContestSeasonSlotId: null }), standing(out.id, { weeksSurvived: 1, outContestSeasonSlotId: null })]);

    await repos().standings.upsertMany(contest.id, [standing(alive.id, { weeksSurvived: 2, outContestSeasonSlotId: null }), standing(out.id, { weeksSurvived: 0, outContestSeasonSlotId: firstSlot })]);

    const rows = await savedSurvivorSeasons(contest.id);
    expect(Object.fromEntries(rows.map((row) => [row.contestEntryId, [row.correctPickCount, row.survivor]]))).toEqual({
      [alive.id]: [2, { weeksSurvived: 2, outContestSeasonSlotId: null }],
      [out.id]: [0, { weeksSurvived: 0, outContestSeasonSlotId: firstSlot }],
    });
    expect((await savedSurvivorSeasons(other.contest.id)).map((row) => row.survivor)).toEqual([otherSeason]);
  });

  it('[leaves-others] ContestEntryStandingRepository.upsertMany writes a bracket entry\'s champion pick with its contest standing, replaces it on a re-settle, writes none for an entry with no pick on the final, and leaves another contest\'s alone', async () => {
    const prisma = getPrisma();
    const { contest, alive, out, base } = await twoWeeks('Bracket champions');
    const other = await twoWeeks('Other bracket champions');
    // One game of the first event, and each entry's pick of either side of it.
    const eventId = expectDefined(expectDefined(await repos().contests.findWithDrawById(contest.id)).sportEventIds[0]);
    await createEventRounds(prisma, eventId, 1);
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: eventId, roundNumber: 1 } } });
    const [home, away] = await prisma.sportEventParticipant.findMany({ where: { sportEventId: eventId }, take: 2, orderBy: { id: 'asc' } });
    const game = await createMatchRow(prisma, { sportEventId: eventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [expectDefined(away).id, expectDefined(home).id], isNeutralSite: false });
    const pick = (contestEntryId: string, side: number) => prisma.contestEntryRoundMatchPrediction.create({
      data: { contestEntryId, sportEventRoundMatchId: game.id, sportEventRoundMatchSideId: rowSideId(game, side), sportEventParticipantId: rowSideTeam(game, side), pickedAt: new Date() },
    });
    const [alivePick, outPick, otherPick] = [await pick(alive.id, HOME_SIDE), await pick(out.id, AWAY_SIDE), await pick(other.alive.id, HOME_SIDE)];
    const standing = (contestEntryId: string, championPredictionId: string | null) => ({ ...base, contestEntryId, correctPickCount: 1, totalScore: 1, survivor: null, bracket: championPredictionId === null ? null : { championPredictionId } });
    await repos().standings.upsertMany(other.contest.id, [{ ...other.base, contestEntryId: other.alive.id, correctPickCount: 1, totalScore: 1, survivor: null, bracket: { championPredictionId: otherPick.id } }]);
    await repos().standings.upsertMany(contest.id, [standing(alive.id, alivePick.id), standing(out.id, outPick.id)]);

    // The re-settle finds the second entry's pick no longer on the final: it has no champion row.
    await repos().standings.upsertMany(contest.id, [standing(alive.id, alivePick.id), standing(out.id, null)]);

    const champions = async (contestId: string) => Object.fromEntries((await prisma.contestEntryStanding.findMany({ where: { contestId }, select: { contestEntryId: true, bracket: { select: { championPredictionId: true } } } }))
      .map((row) => [row.contestEntryId, row.bracket?.championPredictionId ?? null]));
    expect(await champions(contest.id)).toEqual({ [alive.id]: alivePick.id, [out.id]: null });
    expect(await champions(other.contest.id)).toEqual({ [other.alive.id]: otherPick.id });

    // Another re-settle finds no entry with a pick on the final (its game called off): no champion row is left.
    await repos().standings.upsertMany(contest.id, [standing(alive.id, null), standing(out.id, null)]);
    expect(await champions(contest.id)).toEqual({ [alive.id]: null, [out.id]: null });
    expect(await champions(other.contest.id)).toEqual({ [other.alive.id]: otherPick.id });
  });

  it('writes no survivor row for a format with no outputs of its own', async () => {
    const { contest, alive, firstSlot, base } = await twoWeeks('Pick em weeks');
    await repos().slotStandings.upsertMany(contest.id, [firstSlot], [{ ...base, contestEntryId: alive.id, contestSeasonSlotId: firstSlot, correctPickCount: 3, totalScore: 3, survivor: null, rosterPicks: null }], []);
    await repos().standings.upsertMany(contest.id, [{ ...base, contestEntryId: alive.id, correctPickCount: 3, totalScore: 3, survivor: null, bracket: null }]);

    expect((await savedSurvivorWeeks(contest.id)).map((row) => [row.correctPickCount, row.survivor])).toEqual([[3, null]]);
    expect((await savedSurvivorSeasons(contest.id)).map((row) => [row.correctPickCount, row.survivor])).toEqual([[3, null]]);
  });

  it('[leaves-others] ContestEntrySlotStandingRepository.saveSettledSlots (settledSlotsUpdate) saves each covered slot\'s tiebreaker value and counted games, null clearing either, and leaves another contest\'s slots alone', async () => {
    const { contest, firstSlot, secondSlot } = await twoWeeks('Tiebreakers');
    const { contest: other, firstSlot: otherSlot, secondSlot: otherSecondSlot } = await twoWeeks('Other tiebreakers');
    await repos().slotStandings.saveSettledSlots(other.id, [{ contestSeasonSlotId: otherSlot, tiebreakerActual: 51, countedGameCount: 16 }]);
    await repos().slotStandings.saveSettledSlots(contest.id, [{ contestSeasonSlotId: firstSlot, tiebreakerActual: 41, countedGameCount: 14 }, { contestSeasonSlotId: secondSlot, tiebreakerActual: 41, countedGameCount: 14 }]);

    await repos().slotStandings.saveSettledSlots(contest.id, [{ contestSeasonSlotId: secondSlot, tiebreakerActual: null, countedGameCount: 13 }, { contestSeasonSlotId: otherSlot, tiebreakerActual: 7, countedGameCount: 1 }]);

    const saved = await getPrisma().contestSeasonSlot.findMany({ where: { contestId: { in: [contest.id, other.id] } }, select: { id: true, tiebreakerActual: true, countedGameCount: true } });
    expect(Object.fromEntries(saved.map((slot) => [slot.id, [slot.tiebreakerActual, slot.countedGameCount]]))).toEqual({
      [firstSlot]: [41, 14], [secondSlot]: [null, 13], [otherSlot]: [51, 16], [otherSecondSlot]: [null, null],
    });
  });

  it('[leaves-others] ContestEntrySlotStandingRepository.saveSettledRevisions (settledRevisionUpdate) saves the results revision each named covered slot was taken in at, one statement per distinct revision, and findSlotRevisions answers each covered slot with it in one statement, leaving another contest\'s slots and a slot not named alone', async () => {
    const { contest, firstSlot, secondSlot } = await twoWeeks('Revisions');
    const { contest: other, firstSlot: otherSlot } = await twoWeeks('Other revisions');
    await repos().slotStandings.saveSettledRevisions(other.id, [{ contestSeasonSlotId: otherSlot, resultsRevision: 4 }]);

    const versionOf = async (contestId: string) => (await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId }, select: { updatedAt: true } })).updatedAt.getTime();
    const [versionBefore, otherVersionBefore] = [await versionOf(contest.id), await versionOf(other.id)];
    const { statements: sameRevision } = await recordStatements(() => repos().slotStandings.saveSettledRevisions(contest.id, [{ contestSeasonSlotId: firstSlot, resultsRevision: 0 }, { contestSeasonSlotId: secondSlot, resultsRevision: 0 }]));
    // A slot of another contest named under this one is not written: the write is the contest's own slots'.
    const { statements: twoRevisions } = await recordStatements(() => repos().slotStandings.saveSettledRevisions(contest.id, [{ contestSeasonSlotId: firstSlot, resultsRevision: 2 }, { contestSeasonSlotId: otherSlot, resultsRevision: 9 }]));
    const { result: read, statements: readStatements } = await recordStatements(() => repos().slotStandings.findSlotRevisions(contest.id));

    const updates = (statements: ReadonlyArray<{ sql: string }>) => statements.filter((statement) => statement.sql.startsWith('UPDATE')).length;
    expect([updates(sameRevision), updates(twoRevisions), updates(readStatements)]).toEqual([2, 3, 0]);
    expect(new Map(read.map((slot) => [slot.contestSeasonSlotId, [slot.resultsRevision, slot.settledResultsRevision, slot.statusSetByHand]]))).toEqual(new Map([[firstSlot, [0, 2, false]], [secondSlot, [0, 0, false]]]));
    expect((await repos().slotStandings.findSlotRevisions(other.id)).map((slot) => [slot.contestSeasonSlotId, slot.settledResultsRevision])).toEqual(expect.arrayContaining([[otherSlot, 4]]));
    const { statements: none } = await recordStatements(() => repos().slotStandings.saveSettledRevisions(contest.id, []));
    expect(updates(none)).toBe(0);
    // The contest's saved results changed, so its version moves and its boards are read again (#3089); another contest's stays.
    expect(await versionOf(contest.id)).toBeGreaterThan(versionBefore);
    expect(await versionOf(other.id)).toBe(otherVersionBefore);
    await expect(repos().slotStandings.findSlotRevisions(randomUUID())).resolves.toEqual([]);
  });

  it('ContestEntrySlotStandingRepository.findSlotRevisions answers a covered slot\'s raised results revision and that a root admin set its status by hand', async () => {
    const { contest, firstSlot } = await twoWeeks('Raised revisions');
    const [first] = (await repos().slotStandings.findSlotRevisions(contest.id)).filter((slot) => slot.contestSeasonSlotId === firstSlot);
    const seasonSlotId = expectDefined(first).seasonSlotId;
    const admin = await createTestUser({ isRootAdmin: true });
    await raiseSlotResultsRevision(getPrisma(), [seasonSlotId]);
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { statusSetAt: new Date(), statusSetByUserId: admin.user.id } });

    const read = await repos().slotStandings.findSlotRevisions(contest.id);

    expect(read.find((slot) => slot.contestSeasonSlotId === firstSlot)).toEqual({ contestSeasonSlotId: firstSlot, seasonSlotId, resultsRevision: 1, settledResultsRevision: null, statusSetByHand: true });
  });

  it('ContestRepository.findWithCoverageById says a covered slot\'s games have settled once its settle saved a count of them, 0 included, and not while it is open or saved a tiebreaker alone (#4064)', async () => {
    const { contest, firstSlot, secondSlot } = await twoWeeks('Settled weeks');
    const settled = async () => new Map(expectDefined(await repos().contests.findWithCoverageById(contest.id)).coveredSlots.map((slot) => [slot.contestSeasonSlotId, slot.gamesSettled]));

    expect(await settled()).toEqual(new Map([[firstSlot, false], [secondSlot, false]]));
    await repos().slotStandings.saveSettledSlots(contest.id, [{ contestSeasonSlotId: firstSlot, tiebreakerActual: null, countedGameCount: 0 }, { contestSeasonSlotId: secondSlot, tiebreakerActual: 280, countedGameCount: null }]);

    expect(await settled()).toEqual(new Map([[firstSlot, true], [secondSlot, false]]));
  });
});

describe('EventLifecycleService — starting an event\'s contests on the ports (#247)', () => {
  it('activates the event\'s OPEN contest once and wishes every active league member good luck, entrant or not (#845)', async () => {
    const prisma = getPrisma();
    const { owner, league, squads, event } = await createLeagueAndEvent();
    const open = await createContest(league.id, event.id, 'Starts With The Event', ContestStatus.OPEN);
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, open.id)),
        contestId: open.id,
        templateId: await contestTemplateId(prisma, open.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    const draft = await createContest(league.id, event.id, 'Never Opened', ContestStatus.DRAFT);
    const [member, lapsed, onlooker] = await Promise.all([
      createTestUser({ displayName: 'Squad Member' }),
      createTestUser({ displayName: 'Lapsed Member' }),
      createTestUser({ displayName: 'No Entry' }),
    ]);
    await prisma.user.update({ where: { id: lapsed.user.id }, data: { status: 'INACTIVE' } });
    for (const user of [member, lapsed, onlooker]) {
      await prisma.leagueMembership.create({
        data: { leagueId: league.id, userId: user.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() },
      });
    }
    for (const user of [member, lapsed]) {
      await prisma.squadMembership.create({
        data: { squadId: squads[0].id, leagueId: league.id, userId: user.user.id, status: 'ACTIVE', joinedAt: new Date() },
      });
    }
    const alphaEntry = await createEntry(open.id, squads[0].id, 1, 'Alpha Entry');
    await submitEntryEvent(alphaEntry.id, event.id, new Date());
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const jobs = integrationBackgroundJobs();
    const lifecycle = createEventLifecycleService(integrationAdapters(), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(), domainEvents: testDomainEvents({ queue: jobs.queue }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(), goLiveJobs: jobs.queue });
    const emailJobs = createContestEmailJobs(integrationAdapters(), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }),
      notices: createContestNotices(integrationAdapters(), { tiers: integrationTiers(),
        email: emailServiceOver({ providerName: 'smtp', send }),
        appBaseUrl: 'https://app.example.test',
        logger: fakeLogger(),
      }),
      logger: fakeLogger(),
    });
    // Held until the transition has returned, so the contest is seen to go live in the go-live job
    // (#1952), and the good luck emails to come from the job that move writes.
    const runner = integrationBackgroundJobs().runWith({
      ACTIVATE_EVENT_CONTESTS: (payload) => lifecycle.activateEventContests(payload),
      CONTEST_STARTED_EMAILS: (payload) => emailJobs.contestStarted(payload),
    });

    await asWriteRoute(() => asRootAdminRequest(() => lifecycle.applySportEventStatusTransition({
      sportEventId: event.id, toStatus: 'IN_PROGRESS', actor: { type: 'ROOT_ADMIN' },
    })));
    await deliverQueuedEmail();
    expect(send).not.toHaveBeenCalled();
    // The event's status takes no contest live (#3078), and queues no board rebuild (#3114): its one
    // job is the event pages' clear, as a page shows the event's status (#3884).
    await expect(prisma.backgroundJob.findMany({ select: { type: true, payload: true, status: true } })).resolves.toEqual([{ type: BackgroundJobType.CLEAR_EVENT_PAGES, payload: { round: 'FIRST' }, status: BackgroundJobStatus.QUEUED }]);
    await expect(repos().contests.findRowById(open.id)).resolves.toEqual(expect.objectContaining({ status: ContestStatus.OPEN }));
    // The go-live job the contest's lock queued, run by the runner.
    await asJobUnit(() => enqueueOne(jobs.queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: event.id }));
    await runner.drain();

    const [started, untouched] = await Promise.all([
      repos().contests.findWithDrawById(open.id),
      repos().contests.findWithDrawById(draft.id),
    ]);
    expect(started).toEqual(expect.objectContaining({ status: ContestStatus.ACTIVE }));
    expect(untouched?.status).toBe(ContestStatus.DRAFT);
    await deliverQueuedEmail();
    expect(send.mock.calls.map(([message]) => message.to).sort())
      .toEqual([owner.user.email, member.user.email, onlooker.user.email].sort());
    const textTo = (to: string) => send.mock.calls.find(([message]) => message.to === to)?.[0].text ?? '';
    expect(textTo(member.user.email)).toContain('Good luck, everyone.');
    expect(textTo(member.user.email)).toContain('Entries: 1');
    expect(textTo(member.user.email)).toContain(`Watch the leaderboard: https://app.example.test/league/${league.leagueCode}/contests/${open.id}`);
    expect(textTo(member.user.email)).not.toContain('You didn\'t enter this one');
    expect(textTo(onlooker.user.email)).toContain('You didn\'t enter this one');

    // The provider re-sending IN_PROGRESS finds nothing left to start, so nobody is told twice.
    await viaJobHandler(() => lifecycle.applySportEventStatusTransition({
      sportEventId: event.id, toStatus: 'IN_PROGRESS', actor: { type: 'SYSTEM' },
    }));
    await runner.drain();
    await deliverQueuedEmail();
    expect(send).toHaveBeenCalledTimes(3);
    await expect(prisma.backgroundJob.count({ where: { type: 'CONTEST_STARTED_EMAILS' } })).resolves.toBe(1);

    // A retry of the job, after a try that queued the emails but was not marked done, finds
    // each one recorded and sends nothing twice.
    await asWriteRoute(() => enqueueOne(jobs.queue, BackgroundJobType.CONTEST_STARTED_EMAILS, { contestId: open.id, sportEventId: event.id }));
    await runner.drain();
    await deliverQueuedEmail();
    expect(send).toHaveBeenCalledTimes(3);
    await expect(prisma.backgroundJob.findMany({ where: { type: 'CONTEST_STARTED_EMAILS' }, select: { status: true } }))
      .resolves.toEqual([{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }]);
  });
});

describe('EventLifecycleService — an event cancelled under a contest (#845 C7)', () => {
  it('tells the commissioner and the member with a submitted entry of a season contest, and nobody else, that the cancelled event counts for nothing, and says nothing about a one-event or draft contest on it', async () => {
    const prisma = getPrisma();
    const { owner, league, squads, event, suffix } = await createLeagueAndEvent();
    const later = await createLaterEvent(suffix);
    const open = await createContest(league.id, [event.id, later.event.id], 'Season Pool', ContestStatus.OPEN);
    await createContest(league.id, event.id, 'Called Off Pool', ContestStatus.OPEN);
    await createContest(league.id, [event.id, later.event.id], 'Draft Pool', ContestStatus.DRAFT);
    const [member, onlooker] = await Promise.all([
      createTestUser({ displayName: 'Entered Member' }),
      createTestUser({ displayName: 'No Entry' }),
    ]);
    for (const user of [member, onlooker]) {
      await prisma.leagueMembership.create({
        data: { leagueId: league.id, userId: user.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() },
      });
    }
    await prisma.squadMembership.create({
      data: { squadId: squads[0].id, leagueId: league.id, userId: member.user.id, status: 'ACTIVE', joinedAt: new Date() },
    });
    const entry = await createEntry(open.id, squads[0].id, 1, 'Alpha Entry');
    await submitEntryEvent(entry.id, event.id, new Date());
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const jobs = integrationBackgroundJobs();
    const notices = createContestNotices(integrationAdapters(), { tiers: integrationTiers(),
      email: emailServiceOver({ providerName: 'smtp', send }),
      jobs: jobs.queue,
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
    });
    const emailJobs = createContestEmailJobs(integrationAdapters(), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }), notices, logger: fakeLogger() });
    const lifecycle = createEventLifecycleService(integrationAdapters(), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(),
      domainEvents: testDomainEvents({ queue: jobs.queue, sportEventChanged: notices }),
      contestSettlement: calledVia(createContestSettlementService(integrationAdapters(), fakeLogger(), { domainEvents: testDomainEvents({ queue: jobs.queue, sportEventChanged: notices }), ...integrationSettlementWiring() }), viaJobHandler),
      jobs: jobs.queue,
      findings: integrationSyncFindings(),
      goLiveJobs: jobs.queue,
    });
    // Held until the transition has returned, so the email is seen to come from its jobs (#1448, #1458).
    const runner = integrationBackgroundJobs().runWith({
      CONTEST_EVENT_CHANGED_EMAILS: (payload, context) => emailJobs.contestEventChanged(payload, context),
    });

    await asRootAdminRequest(() => lifecycle.applySportEventStatusTransition({
      sportEventId: event.id, toStatus: 'CANCELLED', actor: { type: 'ROOT_ADMIN' },
    }));
    await deliverQueuedEmail();
    expect(send).not.toHaveBeenCalled();

    // The cancellation's own write decides which contests hear of it and carries one job for the
    // one contest that goes on, building no email itself (#1458).
    await expect(prisma.backgroundJob.findMany({ where: { type: 'CONTEST_EVENT_CHANGED_EMAILS' }, select: { payload: true } })).resolves.toEqual([{
      payload: { contestId: open.id, sportEventId: event.id, change: { kind: 'CANCELLED' } },
    }]);
    await runner.drain();
    await deliverQueuedEmail();
    expect(send.mock.calls.map(([message]) => message.to).sort()).toEqual([owner.user.email, member.user.email].sort());
    const toMember = send.mock.calls.find(([message]) => message.to === member.user.email)?.[0];
    expect(toMember?.subject).toBe(`Cancelled: ${event.name}`);
    expect(toMember?.text).toContain(`${event.name} has been cancelled. It counts for nothing in Season Pool.`);
  });
});

describe('Live standings, a job per live contest (#2849)', () => {
  function liveStandings() {
    const jobs = integrationBackgroundJobs();
    return createLiveStandings(integrationAdapters(), { leaderboards: integrationContestService(),
      email: emailServiceOver({ providerName: 'smtp', send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' })) }),
      jobs: jobs.queue,
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
      planEntitlements: integrationPlanEntitlements(),
    });
  }
  /** The contests among `contestIds` with a check queued: other suites' contests may have some too. */
  const queuedFor = async (contestIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({ where: { type: 'CONTEST_LIVE_STANDINGS' }, select: { payload: true } }))
    .map(({ payload }) => ContestLiveStandingsJobPayloadSchema.parse(payload).contestId)
    .filter((contestId) => contestIds.includes(contestId))
    .sort();

  it('queues one check per live contest on an event whose results were written, in the same statements however many are live, and none more for a write in the same minute', async () => {
    const one = await createLeagueAndEvent();
    const three = await createLeagueAndEvent();
    const single = [await createContest(one.league.id, one.event.id, 'Lone Live Pool')];
    const several = await Promise.all(['One', 'Two', 'Three'].map((name) => createContest(three.league.id, three.event.id, `${name} Live Pool`)));
    await createContest(three.league.id, three.event.id, 'Open Pool', ContestStatus.OPEN);
    const standings = liveStandings();
    const now = new Date('2026-06-01T12:00:00.000Z');

    const { statements: oneLive } = await recordStatements(() => endJobAnswer(() => standings.queueEventContests(one.event.id, now)));
    const { statements: threeLive } = await recordStatements(() => endJobAnswer(() => standings.queueEventContests(three.event.id, now)));
    await endJobAnswer(() => standings.queueEventContests(three.event.id, now));

    // One read of the event's contests and one insert of their checks, whether one is live or three.
    expect(statementCounts(threeLive)).toEqual(statementCounts(oneLive));
    expect(statementsOn(threeLive, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    const ids = [...single, ...several].map((contest) => contest.id);
    await expect(queuedFor(ids)).resolves.toEqual([...ids].sort());
  });

  it('SPORT_EVENT_LIVE_STANDINGS [run-twice]: an event\'s job run again at the same time queues no second check', async () => {
    const { league, event } = await createLeagueAndEvent();
    await createContest(league.id, event.id, 'Twice Told Pool');
    const standings = liveStandings();
    const now = new Date('2026-06-01T12:00:00.000Z');

    await endJobAnswer(() => standings.queueEventContests(event.id, now));
    await expectSecondRunWritesNothing(() => endJobAnswer(() => standings.queueEventContests(event.id, now)));
  });

  it('CONTEST_LIVE_STANDINGS [run-twice]: a live contest\'s check with nothing due writes nothing, run once or twice', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Quiet Live Pool');
    const standings = liveStandings();
    const now = new Date('2026-06-01T12:00:00.000Z');

    await expect(standings.tellContest(contest.id, now)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expectSecondRunWritesNothing(() => standings.tellContest(contest.id, now));
  });

  it('CONTEST_STANDINGS_MOMENT [run-twice]: a standings email no longer due writes nothing, run once or twice', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contest = await createContest(league.id, event.id, 'Quiet Moment Pool');
    const standings = liveStandings();
    const now = new Date('2026-06-01T12:00:00.000Z');
    const about = { kind: EmailSubjectKind.CONTEST_EVENT, contestId: contest.id, sportEventId: event.id } as const;

    await expect(standings.tellMoment(about, now)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expectSecondRunWritesNothing(() => standings.tellMoment(about, now));
  });
});

describe('Entry reminders on the Prisma adapters (#845)', () => {
  const HOUR_MS = 60 * 60_000;

  /** An open contest with a configuration and a draft entry, swept by reminders that read `hours` as the root admin last saved them. */
  async function remindedContest(name: string) {
    const prisma = getPrisma();
    const { league, squads, event } = await createLeagueAndEvent();
    const open = await createContest(league.id, event.id, name, ContestStatus.OPEN);
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, open.id)),
        contestId: open.id,
        templateId: await contestTemplateId(prisma, open.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    await createEntry(open.id, squads[0].id, 1, 'Alpha Entry');
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const settings = { hours: [48, 24, 3] };
    const reminders = entryReminderSweeps({
      email: emailServiceOver({ providerName: 'smtp', send }),
      readConfig: () => ({ ...EMAIL_SETTINGS.defaults('prod'), entryReminderHours: settings.hours }),
    });
    // Reminders count back from the contest's lock, not the event's start (#3078).
    const locksAt = await eventLocksAt(prisma, event.id);
    const before = (hours: number, minutes = 0) => new Date(locksAt.getTime() - hours * HOUR_MS + minutes * 60_000);
    // Other suites' contests may be due too; only this league's emails are this test's.
    const sentHere = () => send.mock.calls.map(([message]) => message).filter((message) => message.from.name === league.name);
    return { open, settings, reminders, before, sentHere };
  }

  describe('RECHECK_REMINDERS job', () => {
    it('[run-twice] a second recheck of every contest at the same moment marks no contest due again and writes nothing', async () => {
      const { before } = await remindedContest('Recheck All Twice Pool');
      const recheck = recheckRemindersJobHandler(repos().contests, () => before(72, 2));
      await asWriteRoute(() => recheck({ of: RecheckRemindersOf.ALL_CONTESTS }));

      await expect(expectSecondRunWritesNothing(() => recheck({ of: RecheckRemindersOf.ALL_CONTESTS }))).resolves.toEqual({ changedCount: 0 });
    });

    it('[run-twice] a second recheck of the event at the same moment marks no contest due again and writes nothing', async () => {
      const { open, before } = await remindedContest('Recheck Event Twice Pool');
      const [covered] = (await repos().contests.findWithCoverageById(open.id))?.sportEventIds ?? [];
      const sportEventId = expectDefined(covered, 'event');
      const recheck = recheckRemindersJobHandler(repos().contests, () => before(72, 2));
      await asWriteRoute(() => recheck({ of: RecheckRemindersOf.EVENT, sportEventId }));

      await expect(expectSecondRunWritesNothing(() => recheck({ of: RecheckRemindersOf.EVENT, sportEventId }))).resolves.toEqual({ changedCount: 0 });
    });

    it('[leaves-others] a job for one event marks only that event\'s contests due, and a job for all marks every open contest', async () => {
      const { league, event, suffix } = await createLeagueAndEvent();
      const other = await createLaterEvent(suffix);
      const here = await createContest(league.id, event.id, 'Here', ContestStatus.OPEN);
      const elsewhere = await createContest(league.id, other.event.id, 'Elsewhere', ContestStatus.OPEN);
      const dueAt = () => Promise.all([here, elsewhere].map(async (contest) => (await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { nextReminderAt: true } })).nextReminderAt));
      const at = new Date('2026-06-01T12:00:00.000Z');
      const recheck = recheckRemindersJobHandler(repos().contests, () => at);

      await asWriteRoute(() => recheck({ of: RecheckRemindersOf.EVENT, sportEventId: event.id }));
      await expect(dueAt()).resolves.toEqual([at, null]);

      await asWriteRoute(() => recheck({ of: RecheckRemindersOf.ALL_CONTESTS }));
      await expect(dueAt()).resolves.toEqual([at, at]);
    });

    it('holds a burst of writes for one event as one waiting job, beside the one job waiting for every contest', async () => {
      const { event } = await createLeagueAndEvent();
      const jobs = integrationBackgroundJobs();
      const gamesChanged = { type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: event.id } as const;
      const hoursChanged = { type: DomainEventType.ENTRY_REMINDER_HOURS_CHANGED } as const;
      const waiting = () => getPrisma().backgroundJob.count({ where: { type: 'RECHECK_REMINDERS', status: 'QUEUED', OR: [{ sportEventId: event.id }, { dedupeKey: 'RECHECK_REMINDERS' }] } });
      await getPrisma().backgroundJob.deleteMany({ where: { type: 'RECHECK_REMINDERS', dedupeKey: 'RECHECK_REMINDERS' } });

      for (let write = 0; write < 2; write += 1) {
        const { jobs: collected } = await asTestLaidJob(() => testDomainEvents({ queue: jobs.queue }).collectAll([gamesChanged, hoursChanged]));
        await asWriteRoute(() => jobs.queue.enqueueAll(collected.filter((job) => job.type === BackgroundJobType.RECHECK_REMINDERS)));
      }

      await expect(waiting()).resolves.toBe(2);
    });
  });

  it('queues one entry reminder job per contest whose check has come, in the same statements however many are due, and none more while they wait', async () => {
    const { league, event } = await createLeagueAndEvent();
    const contests = await Promise.all(['One', 'Two', 'Three'].map((name) => createContest(league.id, event.id, `${name} Sweep Pool`, ContestStatus.OPEN)));
    const jobs = integrationBackgroundJobs();
    const reminderSweep = integrationDueSweeps(getAppPrisma(), {
      email: emailServiceOver({ providerName: 'smtp', send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' })) }),
      jobs: jobs.queue,
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
    }).ENTRY_REMINDERS;
    const now = new Date('2026-06-01T12:00:00.000Z');
    const queuedForOurs = async () => (await getPrisma().backgroundJob.findMany({ where: { type: 'CONTEST_ENTRY_REMINDERS' }, select: { payload: true } }))
      .map(({ payload }) => (payload as { contestId: string }).contestId)
      .filter((contestId) => contests.some((contest) => contest.id === contestId))
      .sort();

    await setReminderCheck([contests[0].id], now);
    const { statements: oneDue } = await recordStatements(() => asJobUnit(() => reminderSweep.queueDue(now)));
    await setReminderCheck(contests.map((contest) => contest.id), now);
    const { statements: threeDue } = await recordStatements(() => asJobUnit(() => reminderSweep.queueDue(now)));
    await asJobUnit(() => reminderSweep.queueDue(now));

    // One read of the due contests and one insert of their jobs, whether one is due or three.
    expect(statementCounts(threeDue)).toEqual(statementCounts(oneDue));
    expect(statementsOn(threeDue, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    await expect(queuedForOurs()).resolves.toEqual(contests.map((contest) => contest.id).sort());
  });

  it('CONTEST_ENTRY_REMINDERS [run-twice]: a contest\'s check run again at the same time sends no second reminder and leaves its next check as the first run set it', async () => {
    const { open, before } = await remindedContest('Twice Checked Pool');
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const reminders = createEntryReminders(integrationAdapters(), { tiers: integrationTiers(), sends: integrationOwners().contests.contestEntryReminderSends,
      email: emailServiceOver({ providerName: 'smtp', send }),
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      appBaseUrl: 'https://app.example.test',
    });
    const now = before(48, 1);
    await setReminderCheck([open.id], now);

    const first = await asWriteRoute(() => reminders.remindContest(open.id, now));
    const second = await reminders.remindContest(open.id, now);
    await deliverQueuedEmail();

    expect(first).toMatchObject({ changedCount: 1 });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    const ours = send.mock.calls.map(([message]) => message).filter((message) => message.subject === 'Picks close soon: Twice Checked Pool');
    expect(ours).toHaveLength(1);
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: open.id }, select: { nextReminderAt: true } }))
      .resolves.toEqual({ nextReminderAt: before(24) });
  });

  it('sends a reminder at an hour the root admin added ahead of every contest\'s next one, once the recheck job has run, and not without it', async () => {
    const { open, settings, reminders, before, sentHere } = await remindedContest('Added Hours Pool');
    // Opened 100 hours out: the sweep sets its next look for the 48-hour reminder.
    await setReminderCheck([open.id], before(100));
    await reminders.sweep(before(100));
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: open.id }, select: { nextReminderAt: true } }))
      .resolves.toEqual({ nextReminderAt: before(48) });

    // The root admin adds a 72-hour reminder. Without the recheck, the sweep at that hour does not look at the contest.
    settings.hours = [72, 48, 24, 3];
    await reminders.sweep(before(72, 1));
    await deliverQueuedEmail();
    expect(sentHere()).toEqual([]);

    // The save's recheck job marks every open contest due, and the next sweep sends the 72-hour reminder.
    await recheckRemindersJobHandler(repos().contests, () => before(72, 2))({ of: RecheckRemindersOf.ALL_CONTESTS });
    await reminders.sweep(before(72, 3));
    await deliverQueuedEmail();
    expect(sentHere().map((message) => message.subject)).toEqual(['Picks close soon: Added Hours Pool']);
  });

  it('sends no reminder for an hour added after its moment has passed: the sweep sends only the latest reminder due, which already went', async () => {
    const { open, settings, reminders, before, sentHere } = await remindedContest('Late Hours Pool');
    await setReminderCheck([open.id], before(48, 1));
    await reminders.sweep(before(48, 1));
    await deliverQueuedEmail();
    expect(sentHere()).toHaveLength(1);

    // Two days before close, the root admin adds a 72-hour reminder: its moment passed a day ago.
    settings.hours = [72, 48, 24, 3];
    await recheckRemindersJobHandler(repos().contests, () => before(48, 2))({ of: RecheckRemindersOf.ALL_CONTESTS });
    await reminders.sweep(before(48, 3));
    await deliverQueuedEmail();

    expect(sentHere()).toHaveLength(1);
  });

  it('reminds the league members with nothing submitted for the event, each once, and skips the one who submitted', async () => {
    const prisma = getPrisma();
    const { owner, league, squads, event } = await createLeagueAndEvent();
    const open = await createContest(league.id, event.id, 'Reminded Pool', ContestStatus.OPEN);
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, open.id)),
        contestId: open.id,
        templateId: await contestTemplateId(prisma, open.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    const [drafting, submitted, removed] = await Promise.all([
      createTestUser({ displayName: 'Drafting Member' }),
      createTestUser({ displayName: 'Submitted Member' }),
      createTestUser({ displayName: 'Removed Member' }),
    ]);
    for (const [user, squad, status] of [[drafting, squads[0], 'ACTIVE'], [submitted, squads[1], 'ACTIVE'], [removed, squads[0], 'INACTIVE']] as const) {
      await prisma.leagueMembership.create({
        data: { leagueId: league.id, userId: user.user.id, role: 'MEMBER', status, joinedAt: new Date() },
      });
      await prisma.squadMembership.create({
        data: { squadId: squad.id, leagueId: league.id, userId: user.user.id, status: 'ACTIVE', joinedAt: new Date() },
      });
    }
    await createEntry(open.id, squads[0].id, 1, 'Alpha Entry');
    const bravoEntry = await createEntry(open.id, squads[1].id, 1, 'Bravo Entry');
    await submitEntryEvent(bravoEntry.id, event.id, new Date());
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const reminders = entryReminderSweeps({
      email: emailServiceOver({ providerName: 'smtp', send }),
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
    });
    const locksAt = await eventLocksAt(prisma, event.id);
    const dayBefore = new Date(locksAt.getTime() - 24 * 60 * 60_000 + 60_000);
    // Made OPEN directly, so the sweep is told to look at it, as opening it would (#1170).
    await setReminderCheck([open.id], dayBefore);

    await reminders.sweep(dayBefore);
    await reminders.sweep(dayBefore);
    await deliverQueuedEmail();

    // The sweep moved the check on to the 3-hour reminder.
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: open.id }, select: { nextReminderAt: true } }))
      .resolves.toEqual({ nextReminderAt: new Date(locksAt.getTime() - 3 * 60 * 60_000) });

    // Other suites' contests may be due too; only this league's emails are this test's.
    const ours = send.mock.calls.map(([message]) => message).filter((message) => message.from.name === league.name);
    expect(ours.map((message) => message.to).sort()).toEqual([owner.user.email, drafting.user.email].sort());
    expect(ours.every((message) => message.subject === 'Picks close soon: Reminded Pool')).toBe(true);
    expect(ours.find((message) => message.to === drafting.user.email)?.text).toMatch(/Your .+ entry is (a draft with \d+ of \d+ picked|saved as a draft)\./);
  });
});

describe('Commissioner notices, a job per league (#2850)', () => {
  /** Before the drafts' first event, which starts 2026-06-04 noon, inside the 48 hours C4 warns of. */
  const NOW = new Date('2026-06-03T00:00:00.000Z');

  /** The notices, with an in-memory outbox over `send`, or `email` when a test watches the email tables. */
  function commissionerNotices(send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' })), email = emailServiceOver({ providerName: 'smtp', send })) {
    return calledVia(createCommissionerNotices(integrationAdapters(), { pageSize: TEST_TUNING.size.workPage, offerings: integrationNoticeOfferings(),
      jobs: scheduleDoorOf(integrationBackgroundJobs().queue, JobSchedule.COMMISSIONER_NOTICES),
      email,
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      appBaseUrl: 'https://app.example.test',
      logger: fakeLogger(),
      eventPages: integrationEventPages(),
    }), viaJobHandler);
  }

  /** The commissioner notices sweep, built apart from its due reads and the job starter only (#3415). */
  function commissionerSweep() {
    return integrationDueSweeps(getAppPrisma(), {
      email: emailServiceOver({ providerName: 'smtp', send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' })) }),
      jobs: integrationBackgroundJobs().queue,
      readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      logger: fakeLogger(),
    }).COMMISSIONER_NOTICES;
  }

  /** A league with a draft contest closing within 48 hours of NOW, made days ago, so its C4 is due. */
  async function leagueWithClosingDraft() {
    const { league, event, owner } = await createLeagueAndEvent();
    const draft = await createContest(league.id, event.id, 'Still a Draft', ContestStatus.DRAFT);
    await getPrisma().contest.update({ where: { id: draft.id }, data: { createdAt: new Date('2026-06-01T00:00:00.000Z') } });
    const prisma = getPrisma();
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, draft.id)),
        contestId: draft.id,
        templateId: await contestTemplateId(prisma, draft.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    return { league, event, draft, owner };
  }

  const queuedFor = async (leagueIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({ where: { type: 'LEAGUE_COMMISSIONER_NOTICES' }, select: { payload: true } }))
    .map(({ payload }) => CommissionerNoticesJobPayloadSchema.parse(payload).leagueId)
    .filter((leagueId) => leagueIds.includes(leagueId))
    .sort();

  it('queues one notices job per league due one, in the same statements whether one league is due or three, and sends nothing itself', async () => {
    const sweep = commissionerSweep();
    const first = await leagueWithClosingDraft();
    const { statements: oneDue } = await recordStatements(() => asJobUnit(() => sweep.queueDue(NOW)));
    const more = [await leagueWithClosingDraft(), await leagueWithClosingDraft()];
    const { statements: threeDue } = await recordStatements(() => asJobUnit(() => sweep.queueDue(NOW)));

    expect(statementCounts(threeDue)).toEqual(statementCounts(oneDue));
    expect(statementsOn(threeDue, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    expect(statementsOn(threeDue, StatementVerb.INSERT, 'email_messages')).toEqual([]);
    const ours = [first.league.id, ...more.map(({ league }) => league.id)];
    await expect(queuedFor(ours)).resolves.toEqual([...ours].sort());
  });

  it('LEAGUE_COMMISSIONER_NOTICES [run-twice]: a league\'s notices job run again at the same time queues the same notice jobs, writes nothing itself, and nothing once each notice is told', async () => {
    const notices = commissionerNotices();
    const { league, draft } = await leagueWithClosingDraft();
    const queuedNotices = (answer: BackgroundJobAnswer) => (answer instanceof QueuesJobs
      ? answer.jobs.map((job) => CommissionerNoticeJobPayloadSchema.parse(job.payload))
      : []);

    const first = await notices.noticeLeague(league.id, NOW);
    const second = await expectSecondRunWritesNothing(() => notices.noticeLeague(league.id, NOW));
    expect(queuedNotices(first)).toEqual([{ of: CommissionerNoticeOf.CONTEST_NOT_OPEN, leagueId: league.id, contestId: draft.id }]);
    expect(queuedNotices(second)).toEqual(queuedNotices(first));

    await notices.sendNotice({ of: CommissionerNoticeOf.CONTEST_NOT_OPEN, leagueId: league.id, contestId: draft.id }, NOW);
    await expect(notices.noticeLeague(league.id, NOW)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('LEAGUE_COMMISSIONER_NOTICE [run-twice]: one notice run again at the same time sends its commissioners no second email and writes nothing', async () => {
    const send = mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail' }));
    const notices = commissionerNotices(send);
    const { league, draft, owner } = await leagueWithClosingDraft();
    const notice = { of: CommissionerNoticeOf.CONTEST_NOT_OPEN, leagueId: league.id, contestId: draft.id } as const;

    const first = await notices.sendNotice(notice, NOW);
    // The first run's email is sent first, so its send is not taken for a second write.
    await deliverQueuedEmail();
    // The second run writes no row anywhere, not only no second email.
    const second = await expectSecondRunWritesNothing(() => notices.sendNotice(notice, NOW));
    await deliverQueuedEmail();

    expect(first).not.toBe(DISCARD_BACKGROUND_JOB);
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    const notOpen = send.mock.calls.map(([message]) => message).filter((message) => message.to === owner.user.email && message.subject.includes(draft.name));
    expect(notOpen).toHaveLength(1);
  });

  it('sends each of a league\'s notices in a job of its own: one whose email write is refused fails alone, the other is told, and the next league job queues only the failed one (#3069)', async () => {
    const prisma = getPrisma();
    // The email tables, so the refused write is a real one.
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig: () => EMAIL_SETTINGS.defaults('prod'),
      planEntitlements: integrationPlanEntitlements(), logger: fakeLogger(), wakesSender: false });
    const notices = commissionerNotices(undefined, email);
    const { league, event, draft: told } = await leagueWithClosingDraft();
    const refused = await createContest(league.id, event.id, 'Refused Draft', ContestStatus.DRAFT);
    await prisma.contest.update({ where: { id: refused.id }, data: { createdAt: new Date('2026-06-01T00:00:00.000Z') } });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, refused.id)),
        contestId: refused.id,
        templateId: await contestTemplateId(prisma, refused.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    const runner = integrationBackgroundJobs().runWith({
      LEAGUE_COMMISSIONER_NOTICES: commissionerNoticesJobHandler(notices, () => NOW),
      LEAGUE_COMMISSIONER_NOTICE: commissionerNoticeJobHandler(notices, () => NOW),
    });
    const subjectOf = (contestId: string) => prisma.emailSubjectContest.findMany({ where: { contestId }, select: { contestId: true } });

    await endJobAnswer(() => notices.noticeLeague(league.id, NOW));
    await whileTableRefuses(prisma, 'email_subject_contests', 'INSERT', () => runner.drain(), `NEW.contest_id = '${refused.id}'`);

    await expect(subjectOf(told.id)).resolves.toHaveLength(1);
    await expect(subjectOf(refused.id)).resolves.toEqual([]);
    const noticeJobs = await prisma.backgroundJob.findMany({ where: { type: 'LEAGUE_COMMISSIONER_NOTICE' }, select: { payload: true, status: true } });
    const ours = noticeJobs.flatMap(({ payload, status }) => {
      const notice = CommissionerNoticeJobPayloadSchema.parse(payload);
      return notice.of === CommissionerNoticeOf.CONTEST_NOT_OPEN && notice.leagueId === league.id ? [{ contestId: notice.contestId, status }] : [];
    });
    expect(ours.sort((left, right) => left.status.localeCompare(right.status))).toEqual([
      { contestId: refused.id, status: 'FAILED' },
      { contestId: told.id, status: 'SUCCEEDED' },
    ]);
    const again = await notices.noticeLeague(league.id, NOW);
    expect(again instanceof QueuesJobs ? again.jobs.map((job) => CommissionerNoticeJobPayloadSchema.parse(job.payload)) : [])
      .toEqual([{ of: CommissionerNoticeOf.CONTEST_NOT_OPEN, leagueId: league.id, contestId: refused.id }]);
  });

  it('queues a slot set notice of a whole season\'s 18 slots as one waiting job, and the same set listed in another order joins it rather than failing its league\'s job', async () => {
    const leagueId = randomUUID();
    const seasonSlotIds = Array.from({ length: 18 }, () => randomUUID());
    const queue = integrationBackgroundJobs().queue;
    const queueSlotSet = (ids: readonly string[]) => endJobAnswer(async () => new QueuesJobs(
      [commissionerNoticeJob(queue, { of: CommissionerNoticeOf.SLOT_SET, leagueId, seasonSlotIds: [...ids] })],
      (queuedCount) => ({ changedCount: queuedCount, result: {} }),
    ));

    await queueSlotSet(seasonSlotIds);
    await queueSlotSet([...seasonSlotIds].reverse());

    const waiting = (await getPrisma().backgroundJob.findMany({ where: { type: 'LEAGUE_COMMISSIONER_NOTICE' }, select: { payload: true, status: true } }))
      .filter(({ payload }) => CommissionerNoticeJobPayloadSchema.parse(payload).leagueId === leagueId);
    expect(waiting).toEqual([{ payload: { of: CommissionerNoticeOf.SLOT_SET, leagueId, seasonSlotIds }, status: 'QUEUED' }]);
  });
});

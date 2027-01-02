import { allRead, allReadSlate } from '../../support/feed-rows';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { expectDefined } from '../../support/expect-defined';
import { createEventOnSlots } from '../../support/slotted-events';
import { DISCARD_BACKGROUND_JOB, QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobStartedAs, JobSchedule, AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, EventNameSetBy, BackgroundJobType, BackgroundJobStatus, CompetitionFormat, ContestEventChangeKind, EmailSubjectKind, ProviderCode, ProviderSyncFindingKind, ProviderSyncKind, Sport, ProviderEventIdKind, SyncWriteDisposition, SyncWriteSubject, StartPrecision, JobTrigger } from '@poolmaster/shared/domain';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { SyncTick } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { zAdminOverrideResponse, zErrorEnvelope, zSportEventResponse } from '@poolmaster/contract/sdk/schemas';
import { mapSportEventToDto } from '../../../packages/core-api/src/mappers/sport-events.mapper';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { createTestUser, drainBackgroundJobs, getApp, withoutJsonBodyHeaders, cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationSyncFindings, integrationSeasonTeams, setupIntegrationTests, teardownIntegrationTests, integrationSportEventServices, endJobAnswer, integrationAdapters, integrationEmailOutboxDeps, integrationTiers, integrationPlayerFieldRows, integrationEventDerivations, integrationBoxScoreScoring, integrationJobUnitOfWork, integrationSlotResettles, integrationLockTimes, integrationOwners, integrationSeasonSchedule } from '../helpers';
import { heldHere } from '../../support/job-locks';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { testSlotId } from '../../support/test-slots';
import { syncSlotsFor } from '../../support/sync-slots';
import { vendor } from '../../support/provider-places';
import { contestOnEvents } from '../../support/contest-rows';
import { recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { testDomainEvents } from '../../support/domain-events';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { createEventLifecycleService, createSportEventServices } from '../../../packages/core-api/src/modules/events/wiring';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { runnableSweep } from '../../support/runnable-sweep';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { fakeLogger } from '../../support/fake-logger';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { expectSecondRunWritesNothing } from '../run-twice';
import { linkedProviderEvent } from '../../support/event-edition';
import { recordStatements } from '../statement-log';
import { NO_WEEK_POLLS } from '../../support/week-polls';
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';
import { clearEventPagesJobHandler } from '../../../packages/core-api/src/modules/event-pages/clear-event-pages-job';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';
import { JOB_UNIT_OF_WORK, TEST_TUNING, TEST_CDN_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

// A synced sport league's events created by the sync tick (domain-model-concepts §1 *The sync owns events*, #1725, #2009) against real
// Postgres: the tick queues one events sync job per synced league (#1819), the job runner runs
// them, and they write the league's events; a second tick writes nothing. The provider's tour list is the one stand-in: which provider events
// belong to a league's tour is ProviderSeasonScheduleReader's, tested on its own.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-03-01T12:00:00Z');

/** A golf league named for its tour, synced from BALLDONTLIE's PGA TOUR unless `synced` is false. */
async function golfLeague({ synced = true, isActive = true }: { synced?: boolean; isActive?: boolean } = {}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Synced Tour ${randomUUID().slice(0, 8)}`, isActive } });
  // A migration's league has its Seasons mapped to the provider's; this year's is current (#2003).
  if (synced) {
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
    const seasonIds = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027, 2028]);
    // Each Season's tournament has its slot, mapped by the provider's id for it and listed by a template (#2005).
    for (const [index, year] of [2027, 2028].entries()) {
      await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: vendor(tourEventId(league.name, year)), seasonIds: [seasonIds[index]] });
    }
  }
  return league;
}

const DAY = 24 * 60 * 60 * 1000;

/** The provider's id for a tour's tournament in a year, which is also the code it names the tournament's place by. */
const tourEventId = (tour: string, year: number) => `${tour}-${year}`;

/** The provider's events for a tour and Season: one tournament a year, named by its tour, moved by `shiftDays`. */
function tourEvent(tour: string, year: number, shiftDays = 0, name = `${tour} Open`) {
  const startDate = new Date(Date.UTC(year, 5, 10, 12) + shiftDays * DAY);
  const endDate = new Date(Date.UTC(year, 5, 13, 12) + shiftDays * DAY);
  const externalId = tourEventId(tour, year);
  return { externalId, idKind: ProviderEventIdKind.EVENT, name, venue: 'Course', location: 'Monterey, California, United States', startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds: 4, providerSlots: [{ place: vendor(externalId), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }] };
}

function buildScheduler(feed: { shiftDays: number; name?: string; venue?: string | null; location?: string | null; dropped?: boolean; format?: CompetitionFormat } = { shiftDays: 0 }, emailConfig = { rescheduleNoticeGapHours: 24 }) {
  const prisma = getAppPrisma();
  const listSeasonEvents = jest.fn(async (sportLeagueId: string, providerSeasonId: string) => {
    const league = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId } });
    const listed = { ...tourEvent(league.name, Number(providerSeasonId), feed.shiftDays, feed.name), ...(feed.venue !== undefined && { venue: feed.venue }), ...(feed.location !== undefined && { location: feed.location }), ...(feed.format !== undefined && { format: feed.format }) };
    // A feed that dropped the tournament lists another in its place, which no slot places.
    return allReadSlate(feed.dropped === true ? [{ ...listed, externalId: `${listed.externalId}-other`, name: 'Other Open', providerSlots: [] }] : [listed]);
  });
  const backgroundJobs = integrationBackgroundJobs(prisma);
  const notice = recordingSportEventChangedNotice();
  // What the sync's writes clear at the CDN, in place of CloudFront.
  const cdn = new RecordingCdnInvalidator();
  // The sync and its findings on one clock that starts at NOW and moves on, so a run's resolve by
  // its start compares like with like (#1735).
  const startedAt = Date.now();
  const clock = () => new Date(NOW.getTime() + Date.now() - startedAt);
  const findings = integrationSyncFindings(prisma, undefined, clock);
  // A moved start's members' notice is recorded, as the app's contest notices would queue it.
  const { sportEvents } = createSportEventServices(
    integrationAdapters(prisma), undefined, integrationTiers(prisma),
    createEventLifecycleService(integrationAdapters(prisma), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(), domainEvents: testDomainEvents({ queue: backgroundJobs.queue, sportEventChanged: notice }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(prisma), goLiveJobs: backgroundJobs.queue }),
    testDomainEvents({ queue: backgroundJobs.queue }), integrationSyncFindings(prisma), () => emailConfig,
    undefined, integrationSeasonSchedule(prisma), integrationPlayerFieldRows(testDomainEvents({ queue: backgroundJobs.queue }), prisma), integrationEventDerivations(prisma), true, integrationBoxScoreScoring(prisma), integrationSlotResettles(prisma),
    new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK), integrationLockTimes(prisma),
  );
  // One ledger marks the run and records its outcome, as the app wires it.
  const runLedger = new ProviderSyncRunLedger(integrationOwners(prisma).ingestion.providerSyncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
  const leagueEventsSync = new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: integrationAdapters().championshipYears,
    sportLeagues: integrationAdapters(prisma).sportLeagueSyncs,
    seasonSchedule: { listSeasonEvents, listLeagueTeams: async () => allRead([]), listRegularSeasonGames: async () => allRead([]), listTimedStarts: async () => [], readSeasonScheduleState: async () => null },
    firstGames: { read: async () => [], write: async () => [] },
    // No feed here states whether a Season's schedule is whole (#2644).
    seasonScheduleStates: { fromFeed: async () => null },
    ratingWindow: { windowSlotsNeeded: async () => [] },
    slotStatuses: { cancelUnplayedWeek: async () => false },
    seasonTeams: integrationSeasonTeams(prisma),
    seasonRows: integrationAdapters(prisma).sportLeagueSeasons,
    runMarks: new FetchingJobRunMarks(runLedger, integrationJobUnitOfWork(prisma)),
    seasons: integrationAdapters(prisma).sportLeagueSeasons,
    findings,
    sportEvents,
    runLedger,
    weekPolls: NO_WEEK_POLLS,
    jobs: backgroundJobs.queue,
    syncNowJobs: backgroundJobs.queue.as(JobStartedAs.OWN_REQUEST),
    now: clock,
  });
  const runner = backgroundJobs.runWith({
    SYNC_LEAGUE_EVENTS: { parts: (payload, context) => leagueEventsSync.parts(payload, context) },
    // An event whose held-back start settled is told in a job of its own (#3150).
    TELL_SETTLED_EVENT_START: (payload) => sportEvents.tellSettledStart(payload.sportEventId),
    // The tick also syncs the field of the events it created; that sync is not this test's.
    SYNC_EVENT_FIELD: () => Promise.resolve({ changedCount: 0 }),
    // And it checks the provider's findings, which are not this test's either (#2921).
    CHECK_PROVIDER_FINDINGS: { parts: () => Promise.resolve({ parts: [], close: () => Promise.resolve(DISCARD_BACKGROUND_JOB) }) },
    // A change an event page shows clears the pages, as the app's handler runs it (#3884).
    CLEAR_EVENT_PAGES: clearEventPagesJobHandler(cdn, backgroundJobs.queue, clock, TEST_CDN_TUNING.settleMs),
  });
  const tick = runnableSweep((sweeps) => new SyncTick({ recheckMs: TEST_TUNING.checkEvery.fastMs, sweeps,
    unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
    sportLeagues: integrationAdapters(prisma).sportLeagueSyncs,
    dueWork: integrationAdapters().syncDueWork,
    jobHistory: integrationOwners(prisma).jobQueue.backgroundJobs,
    jobs: scheduleDoorOf(backgroundJobs.queue, JobSchedule.SYNC_TICK),
    registry: registryWith(fakeSportDataProvider()),
    schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) },
    notifiedProviderCadence: () => Promise.resolve(new Map()),
    jobLock: heldHere(),
    // A tick a day after the last, so each league's events sync is due again even off season,
    // whose default interval is the longest (these leagues' Seasons have not started).
    now: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
  }));
  /** One tick, and the jobs it queued run to the end. */
  const scheduler = {
    async runSweep(): Promise<void> {
      // Through its starter, the sweep, which opens the tick's unit of work (#3697).
      await tick.runSweep();
      await runner.drain();
    },
  };
  return { scheduler, listSeasonEvents, leagueEventsSync, runner, notice, sportEvents, cdn, clearPages: clearEventPagesJobHandler(cdn, backgroundJobs.queue, clock, TEST_CDN_TUNING.settleMs) };
}

describe('Synced event creation', () => {
  it('creates each synced league\'s events for its current Season and the next as linked drafts in those Seasons, and nothing for leagues not synced or inactive', async () => {
    const synced = await golfLeague();
    const unsynced = await golfLeague({ synced: false });
    const inactive = await golfLeague({ isActive: false });
    const { scheduler, listSeasonEvents } = buildScheduler();

    await scheduler.runSweep();

    const events = await getPrisma().sportEvent.findMany({
      where: { sportLeagueId: { in: [synced.id, unsynced.id, inactive.id] } },
      include: { sportLeagueSeason: true, providerMappings: { select: { externalId: true, provider: { select: { code: true } }, sportLeagueProviderMapping: { select: { syncKinds: { select: { sportLeagueId: true }, where: { syncKind: ProviderSyncKind.EVENTS } } } } } } },
      orderBy: { startDate: 'asc' },
    });
    // Each created event is kept under the provider's id for it, through the league's selected mapping (#2004).
    expect(events.map((event) => [event.sportLeagueId, event.sportLeagueSeason.championshipYear, event.providerMappings, event.status])).toEqual([
      [synced.id, 2027, [{ externalId: `${synced.name}-2027`, provider: { code: ProviderCode.BALLDONTLIE }, sportLeagueProviderMapping: { syncKinds: [{ sportLeagueId: synced.id }] } }], 'DRAFT'],
      [synced.id, 2028, [{ externalId: `${synced.name}-2028`, provider: { code: ProviderCode.BALLDONTLIE }, sportLeagueProviderMapping: { syncKinds: [{ sportLeagueId: synced.id }] } }], 'DRAFT'],
    ]);
    expect(new Set(listSeasonEvents.mock.calls.map(([sportLeagueId]) => sportLeagueId))).toEqual(new Set([synced.id]));
  });

  it('creates nothing on a second sweep: the events are already linked', async () => {
    const synced = await golfLeague();
    const { scheduler } = buildScheduler();

    await scheduler.runSweep();
    await scheduler.runSweep();

    expect(await getPrisma().sportEvent.count({ where: { sportLeagueId: synced.id } })).toBe(2);
  });

  it('clears the public event pages at the CDN on a sweep that creates events, and clears nothing on a second sweep that creates none', async () => {
    await golfLeague();
    const { scheduler, cdn } = buildScheduler();

    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([PublicReadPath.EVENT_PAGES]);

    cdn.reset();
    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([]);
  });

  it('CLEAR_EVENT_PAGES job [run-twice]: a second run of the clear a moved event queued clears the pages again, writes nothing itself and answers one more settled round (#3884)', async () => {
    await golfLeague();
    const feed = { shiftDays: 0, name: undefined as string | undefined };
    const { scheduler, cdn, clearPages } = buildScheduler(feed);
    await scheduler.runSweep();
    feed.shiftDays = 7;
    cdn.reset();
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([PublicReadPath.EVENT_PAGES]);
    // Each first round's run queued its settled round, not yet due: no worker waited out the settle (audit E1).
    const settled = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES, status: BackgroundJobStatus.QUEUED }, select: { payload: true, dedupeKey: true } });
    expect(settled).toEqual(cdn.calls.map(() => ({ payload: { round: 'SETTLED' }, dedupeKey: null })));
    cdn.reset();
    const again = { jobId: 'clear-event-pages-again', attempt: 2, renewLease: async () => true, trigger: JobTrigger.SYSTEM };

    const answer = await expectSecondRunWritesNothing(async () => viaJobHandler(async () => (await clearPages.fetch({ round: 'FIRST' }, again))()));
    expect(answer instanceof QueuesJobs ? answer.jobs.map((job) => job.payload) : answer).toEqual([{ round: 'SETTLED' }]);
    expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES]]);
  });

  it('clears the public event pages at the CDN on a sweep that moves an event\'s slot dates, and on one that only renames it, and clears nothing on a sweep that changes nothing (#3884)', async () => {
    await golfLeague();
    const feed = { shiftDays: 0, name: undefined as string | undefined };
    const { scheduler, cdn } = buildScheduler(feed);
    await scheduler.runSweep();

    cdn.reset();
    feed.shiftDays = 7;
    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([PublicReadPath.EVENT_PAGES]);

    cdn.reset();
    feed.name = 'Renamed Open';
    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([PublicReadPath.EVENT_PAGES]);

    cdn.reset();
    await scheduler.runSweep();
    expect(cdn.paths()).toEqual([]);
  });

  it('raises a root-admin ERROR on a covered event before it starts once the feed drops it, none on an uncovered one, with no email or notice to anyone, and resolves it once the feed lists it again (#2431)', async () => {
    const synced = await golfLeague();
    const feed = { shiftDays: 0, dropped: false };
    const { scheduler } = buildScheduler(feed);
    await scheduler.runSweep();
    const prisma = getPrisma();
    const [covered] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: covered.id }, data: { status: 'SCHEDULED' } });
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `DROP${suffix}`, name: `Dropped League ${suffix}`, iconKey: 'TROPHY' } });
    await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [covered.id])), name: `Dropped Contest ${suffix}`, status: 'OPEN', contestType: 'TIERED' } });
    const findings = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: synced.id, kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED },
      select: { severity: true, status: true, sportEventId: true, providerValue: true, providerValueName: true },
    });
    // Every job that sends an email to a commissioner or member is one of these.
    const emailJobs = () => prisma.backgroundJob.count({ where: { type: { in: ['CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'CONTEST_RESULTS_CORRECTED_EMAILS'] } } });
    const emailJobsBefore = await emailJobs();
    const emailsBefore = await prisma.emailMessage.count();

    feed.dropped = true;
    await scheduler.runSweep();

    expect(await findings()).toEqual([{ severity: 'ERROR', status: 'OPEN', sportEventId: covered.id, providerValue: `${synced.name}-2027`, providerValueName: null }]);
    // Nothing queued or sent tells a commissioner or member.
    expect(await emailJobs()).toBe(emailJobsBefore);
    expect(await prisma.emailMessage.count()).toBe(emailsBefore);

    feed.dropped = false;
    await scheduler.runSweep();

    expect(await findings()).toEqual([expect.objectContaining({ sportEventId: covered.id, status: 'RESOLVED' })]);
  });

  it('raises EVENT_FORMAT_NOT_SCORED as INFO for a tournament of a format the provider does not score, making no event, and as ERROR once a tournament already made is sent with one (#2430)', async () => {
    const synced = await golfLeague();
    const feed: { shiftDays: number; format?: CompetitionFormat } = { shiftDays: 0, format: CompetitionFormat.TEAM_SCORE };
    const { scheduler } = buildScheduler(feed);
    const prisma = getPrisma();
    const open = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: synced.id, kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, status: 'OPEN' },
      select: { severity: true, sportEventId: true, providerValue: true, providerValueName: true },
      orderBy: { providerValue: 'asc' },
    });
    const finding = (year: number, severity: string) => ({ severity, sportEventId: null, providerValue: `${synced.name}-${String(year)}`, providerValueName: `${synced.name} Open: Team stroke play` });

    await scheduler.runSweep();

    expect(await prisma.sportEvent.count({ where: { sportLeagueId: synced.id } })).toBe(0);
    expect(await open()).toEqual([finding(2027, 'INFO'), finding(2028, 'INFO')]);

    // The feed sends the tournaments with no format: they are made, and the findings resolve.
    feed.format = undefined;
    await scheduler.runSweep();
    expect(await prisma.sportEvent.count({ where: { sportLeagueId: synced.id } })).toBe(2);
    expect(await open()).toEqual([]);

    // Sent with an unscored format again, they are our events now: a root admin's to act on.
    feed.format = CompetitionFormat.TEAM_SCORE;
    await scheduler.runSweep();
    expect(await open()).toEqual([finding(2027, 'ERROR'), finding(2028, 'ERROR')]);
  });

  it('moves a released event and its rounds when the provider moves it, giving it a new schedule version, renames it, and leaves a completed one as it was (#1727, #3114)', async () => {
    const synced = await golfLeague();
    const feed = { shiftDays: 0, name: undefined as string | undefined };
    const { scheduler } = buildScheduler(feed);
    await scheduler.runSweep();
    const prisma = getPrisma();
    const [released, completed] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: released.id }, data: { status: 'SCHEDULED' } });
    await prisma.sportEvent.update({ where: { id: completed.id }, data: { status: 'COMPLETED' } });

    const scheduleVersions = async () => (await prisma.sportEvent.findMany({ where: { id: { in: [released.id, completed.id] } }, select: { id: true, scheduleVersion: true } }))
      .sort((left, right) => (left.id === released.id ? -1 : right.id === released.id ? 1 : 0)).map((event) => event.scheduleVersion);
    const [releasedBefore] = await scheduleVersions();

    feed.shiftDays = 7;
    feed.name = 'Renamed Open';
    await scheduler.runSweep();

    // The moved event gets a new schedule version, so its contests' kept boards are not served
    // past the new start (#3114).
    const [releasedAfter] = await scheduleVersions();
    expect(releasedAfter).toBeGreaterThan(expectDefined(releasedBefore));
    const after = await prisma.sportEvent.findMany({
      where: { id: { in: [released.id, completed.id] } },
      include: { roundSchedule: { orderBy: { roundNumber: 'asc' } } },
      orderBy: { startDate: 'asc' },
    });
    expect(after.map((event) => [event.name, event.startDate.toISOString(), event.roundSchedule[0]?.scheduledDate.toISOString()])).toEqual([
      ['Renamed Open', '2027-06-17T12:00:00.000Z', '2027-06-17T12:00:00.000Z'],
      [completed.name, completed.startDate.toISOString(), completed.startDate.toISOString()],
    ]);
  });

  it('records on each run a change row for each event it created and for the details it moved or renamed, with what they were before, and none for an event it left as it was (#3283)', async () => {
    const synced = await golfLeague();
    const feed = { shiftDays: 0, name: undefined as string | undefined };
    const { scheduler } = buildScheduler(feed);
    const prisma = getPrisma();
    const lastRunRows = async () => {
      const run = await prisma.providerSyncRun.findFirstOrThrow({ where: { sportLeagueId: synced.id, kind: ProviderSyncKind.EVENTS }, orderBy: { startedAt: 'desc' }, select: { detailsJson: true, changedCount: true } });
      const details = run.detailsJson as { writeDiagnostics: { rows: Array<{ entityType: string; disposition: string; internalId?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }> } };
      return { changedCount: run.changedCount, rows: details.writeDiagnostics.rows.filter((row) => row.entityType === SyncWriteSubject.SPORT_EVENT) };
    };

    await scheduler.runSweep();
    const [released, later] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    const created = await lastRunRows();
    expect(created.rows.map(({ disposition, internalId }) => [disposition, internalId])).toEqual(expect.arrayContaining([
      [SyncWriteDisposition.CREATED, released.id],
      [SyncWriteDisposition.CREATED, later.id],
    ]));

    await scheduler.runSweep();
    expect((await lastRunRows()).rows).toEqual([]);

    await prisma.sportEvent.update({ where: { id: released.id }, data: { status: 'SCHEDULED' } });
    feed.name = 'Renamed Open';
    await scheduler.runSweep();
    const renamed = (await lastRunRows()).rows.find((row) => row.internalId === released.id);
    expect(renamed).toMatchObject({ disposition: SyncWriteDisposition.UPDATED, before: { name: released.name }, after: { name: 'Renamed Open' } });
  });

  it('keeps a held event\'s dates and rounds fed from its slots while its status stays where the hold left it (#1735)', async () => {
    const synced = await golfLeague();
    const feed = { shiftDays: 0 };
    const { scheduler } = buildScheduler(feed);
    await scheduler.runSweep();
    const prisma = getPrisma();
    const [held] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: held.id }, data: { status: 'SCHEDULED', autoLifecycleEnabled: false } });

    feed.shiftDays = 3;
    await scheduler.runSweep();

    const after = await prisma.sportEvent.findUniqueOrThrow({ where: { id: held.id }, include: { roundSchedule: { orderBy: { roundNumber: 'asc' } }, slots: { include: { seasonSlot: true } } } });
    expect([after.status, after.autoLifecycleEnabled]).toEqual(['SCHEDULED', false]);
    expect([after.startDate.toISOString(), after.endDate?.toISOString(), after.roundSchedule[0]?.scheduledDate.toISOString()])
      .toEqual(['2027-06-13T12:00:00.000Z', '2027-06-16T12:00:00.000Z', '2027-06-13T12:00:00.000Z']);
    // One computation: the event's dates are its slot's.
    expect(after.slots.map(({ seasonSlot }) => [seasonSlot.startsAt?.toISOString(), seasonSlot.endsAt?.toISOString()])).toEqual([[after.startDate.toISOString(), after.endDate?.toISOString()]]);
  });

  it('tells members of a feed\'s move once, writes its moves inside the email settings\' gap with no second notice and an EVENT_START_FLAPPING warning, tells them the start the feed settles on once, and tells them again once the gap has passed (#1735)', async () => {
    const synced = await golfLeague();
    const feed = { shiftDays: 0 };
    const emailConfig = { rescheduleNoticeGapHours: 24 };
    const { scheduler, notice } = buildScheduler(feed, emailConfig);
    await scheduler.runSweep();
    const prisma = getPrisma();
    const [moving] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: moving.id }, data: { status: 'SCHEDULED' } });
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `FLAP${suffix}`, name: `Flapping League ${suffix}`, iconKey: 'TROPHY' } });
    const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [moving.id])), name: `Flapping Contest ${suffix}`, status: 'OPEN', contestType: 'TIERED' } });
    const noticeCalls = () => notice.sportEventChangedJobs.mock.calls.filter(([sportEventId]) => sportEventId === moving.id);
    const noticeJobs = () => noticeCalls().length;
    const flapping = () => prisma.providerSyncFinding.findMany({ where: { sportLeagueId: synced.id, kind: ProviderSyncFindingKind.EVENT_START_FLAPPING }, select: { severity: true, status: true, sportEventId: true } });
    const startOf = async () => (await prisma.sportEvent.findUniqueOrThrow({ where: { id: moving.id } })).startDate.toISOString();
    /** The member's email of the move to `startsAt`, as its job records it, recorded `hoursAgo` before now. */
    const toldMembers = async (hoursAgo: number, startsAt: string) => {
      const movedTo = new Date(startsAt);
      const { message } = await integrationOwners().email.emailMessages.record({
        templateKey: 'CONTEST_EVENT_CHANGED', leagueId: league.id, contestId: contest.id,
        about: { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId: contest.id, sportEventId: moving.id, backgroundJobId: randomUUID(), startsAt: movedTo },
        recipientEmail: `member-${suffix.toLowerCase()}@integration.test`,
        fromName: 'Flapping League', fromAddress: 'league@integration.test', status: 'SKIPPED', skipReason: 'OPTED_OUT',
      });
      await prisma.emailSubjectContestEventRescheduled.update({ where: { emailMessageId: message.id }, data: { createdAt: new Date(Date.now() - hoursAgo * 3_600_000) } });
    };

    feed.shiftDays = 1;
    await scheduler.runSweep();
    expect(noticeJobs()).toBe(1);
    await toldMembers(1, '2027-06-11T12:00:00.000Z');

    feed.shiftDays = 2;
    await scheduler.runSweep();
    expect(await startOf()).toBe('2027-06-12T12:00:00.000Z');
    expect(noticeJobs()).toBe(1);
    expect(await flapping()).toEqual([{ severity: 'WARNING', status: 'OPEN', sportEventId: moving.id }]);

    // The feed settles on the held start: members are told it once.
    await scheduler.runSweep();
    expect(noticeJobs()).toBe(2);
    expect(noticeCalls().at(-1)?.slice(0, 2)).toEqual([moving.id, { kind: ContestEventChangeKind.RESCHEDULED }]);
    expect(await flapping()).toEqual([expect.objectContaining({ sportEventId: moving.id, status: 'RESOLVED' })]);
    await toldMembers(0, '2027-06-12T12:00:00.000Z');
    await scheduler.runSweep();
    expect(noticeJobs()).toBe(2);

    // The gap is the setting's: shortened, the email a little longer ago than it is lies outside.
    emailConfig.rescheduleNoticeGapHours = 2;
    await prisma.emailSubjectContestEventRescheduled.updateMany({ where: { sportEventId: moving.id }, data: { createdAt: new Date(Date.now() - (2 * 60 + 1) * 60_000) } });
    feed.shiftDays = 3;
    await scheduler.runSweep();
    expect(await startOf()).toBe('2027-06-13T12:00:00.000Z');
    expect(noticeJobs()).toBe(3);
    expect(await flapping()).toEqual([expect.objectContaining({ sportEventId: moving.id, status: 'RESOLVED' })]);
  });

  it('TELL_SETTLED_EVENT_START [run-twice]: told again before its email went, a settled start queues no second email job and writes nothing; once members were told it, it tells nothing (#3150)', async () => {
    const synced = await golfLeague();
    const { scheduler } = buildScheduler();
    await scheduler.runSweep();
    // The app's change email notices, over a queue no runner works, so the email job stays waiting.
    const appPrisma = getAppPrisma();
    const { queue } = integrationBackgroundJobs(appPrisma);
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(appPrisma), readConfig: () => EMAIL_SETTINGS.defaults('prod'), planEntitlements: integrationPlanEntitlements(appPrisma), logger: fakeLogger() });
    const notices = createContestNotices(integrationAdapters(appPrisma), { tiers: integrationTiers(), email, jobs: queue, appBaseUrl: 'https://app.example.test', logger: fakeLogger() });
    const { sportEvents } = createSportEventServices(
      integrationAdapters(appPrisma), undefined, integrationTiers(appPrisma),
      createEventLifecycleService(integrationAdapters(appPrisma), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(), domainEvents: testDomainEvents({ queue, sportEventChanged: notices }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(appPrisma), goLiveJobs: queue }),
      testDomainEvents({ queue }), integrationSyncFindings(appPrisma), () => ({ rescheduleNoticeGapHours: 24 }),
      undefined, integrationSeasonSchedule(appPrisma), integrationPlayerFieldRows(testDomainEvents({ queue }), appPrisma), integrationEventDerivations(appPrisma), true, integrationBoxScoreScoring(appPrisma), integrationSlotResettles(appPrisma), new PrismaUnitOfWork(appPrisma, JOB_UNIT_OF_WORK), integrationLockTimes(appPrisma));
    const prisma = getPrisma();
    const [event] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SETL${suffix}`, name: `Settled League ${suffix}`, iconKey: 'TROPHY' } });
    const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Settled Contest ${suffix}`, status: 'OPEN', contestType: 'TIERED' } });
    /** The members' email of a move to `startsAt`, as its job records it. */
    const toldMembers = async (startsAt: Date) => integrationOwners().email.emailMessages.record({
      templateKey: 'CONTEST_EVENT_CHANGED', leagueId: league.id, contestId: contest.id,
      about: { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId: contest.id, sportEventId: event.id, backgroundJobId: randomUUID(), startsAt },
      recipientEmail: `member-${suffix.toLowerCase()}@integration.test`,
      fromName: 'Settled League', fromAddress: 'league@integration.test', status: 'SKIPPED', skipReason: 'OPTED_OUT',
    });
    // Members were last told a start a day before the one the feed settled on.
    await toldMembers(new Date(event.startDate.getTime() - DAY));

    // Its email job, and the event pages' clear that a told start move queues (#3884).
    await expect(endJobAnswer(() => sportEvents.tellSettledStart(event.id))).resolves.toEqual({ changedCount: 2 });
    await expectSecondRunWritesNothing(() => endJobAnswer(() => sportEvents.tellSettledStart(event.id)));
    await toldMembers(event.startDate);
    await expect(expectSecondRunWritesNothing(() => endJobAnswer(() => sportEvents.tellSettledStart(event.id)))).resolves.toBe(DISCARD_BACKGROUND_JOB);

    expect(await prisma.backgroundJob.count({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, payload: { path: ['contestId'], equals: contest.id } } })).toBe(1);
  });

  it('reads each event the sync created as synced, and a test event on a test slot of the same league as a test event (#1729, #2004)', async () => {
    const synced = await golfLeague();
    const { scheduler } = buildScheduler();
    await scheduler.runSweep();
    const { sportEvents } = integrationSportEventServices();
    // A test event on a test slot of the league, as a test events document makes one.
    const { currentSeasonId } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: synced.id }, select: { currentSeasonId: true } });
    const manual = await createEventOnSlots(getPrisma(), {
      sportLeagueId: synced.id,
      sportLeagueSeasonId: expectDefined(currentSeasonId),
      seasonSlotIds: [await testSlotId(getPrisma(), synced.id, new Date('2027-08-01T12:00:00Z'))],
      name: 'Members Cup',
    });

    const events = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: synced.id }, select: { id: true } });
    const flags = await Promise.all(events.map(async ({ id }) => {
      const read = mapSportEventToDto(await sportEvents.requireAdminSummary(id));
      return [read.name, !read.isTestData] as const;
    }));
    const byName = (a: readonly [string | null, boolean], b: readonly [string | null, boolean]) => String(a[0]).localeCompare(String(b[0]));
    expect([...flags].sort(byName)).toEqual(([
      ['Members Cup', false],
      [`${synced.name} Open`, true],
      [`${synced.name} Open`, true],
    ] as const).slice().sort(byName));
    expect((await sportEvents.requireAdminSummary(manual.id)).sync.providerMappings).toEqual([]);
  });
});

describe('a root admin\'s correction of a synced event\'s own name and venue meets the events sync (#3285)', () => {
  const NOTE = 'The tour renamed it after the feed was cut.';

  /** A synced league's first event, released, with the scheduler that syncs it and a root admin. */
  async function releasedSyncedEvent(feed: { shiftDays: number; name?: string; venue?: string | null; location?: string | null }) {
    const synced = await golfLeague();
    const { scheduler } = buildScheduler(feed);
    await scheduler.runSweep();
    const prisma = getPrisma();
    const [event] = await prisma.sportEvent.findMany({ where: { sportLeagueId: synced.id }, orderBy: { startDate: 'asc' } });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });
    const admin = await createTestUser({ isRootAdmin: true });
    // The app's own runner shares the job table with this test's: a write wakes it, so it is let finish
    // before the next sweep, or it could claim the sync that sweep queues.
    const patch = async (payload: Record<string, unknown>) => {
      const answer = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}`, headers: admin.headers, payload });
      await drainBackgroundJobs();
      return answer;
    };
    const remove = (overrideId: string) => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/removal`, headers: withoutJsonBodyHeaders(admin.headers) });
    const overrides = () => prisma.adminOverride.findMany({ where: { sportEventId: event.id }, select: { id: true, fact: true, kind: true, status: true, closeReason: true, heldFeedValueAt: true }, orderBy: { enteredAt: 'asc' } });
    const stored = () => prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { name: true, venue: true, location: true } });
    return { synced, scheduler, event, admin, patch, remove, overrides, stored };
  }

  it('holds a corrected name over the feed\'s renames, keeping the feed\'s name on the open correction, and closes it as agreed once the feed sends the admin\'s name', async () => {
    const feed = { shiftDays: 0, name: undefined as string | undefined };
    const { scheduler, patch, overrides, stored, event, admin } = await releasedSyncedEvent(feed);

    const corrected = await patch({ name: 'The Admin Open', note: NOTE });
    feed.name = 'Feed Renamed Open';
    await scheduler.runSweep();

    expect(corrected.statusCode).toBe(200);
    expect(zSportEventResponse.parse(corrected.json()).event.name).toBe('The Admin Open');
    expect((await stored()).name).toBe('The Admin Open');
    expect(await overrides()).toEqual([expect.objectContaining({ fact: AdminOverrideFact.EVENT_NAME, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, heldFeedValueAt: expect.any(Date) })]);
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: withoutJsonBodyHeaders(admin.headers) });
    expect(zSportEventResponse.parse(read.json()).event.nameSetBy).toBe(EventNameSetBy.FEED);
    // Each fact's entry is a correction: offered, with a note, and never cleared by an entry (#3894).
    expect(zSportEventResponse.parse(read.json()).event.factEntries).toEqual({ name: { refusal: null, noteRequired: true, clearable: false }, venue: { refusal: null, noteRequired: true, clearable: false }, location: { refusal: null, noteRequired: true, clearable: false } });

    feed.name = 'The Admin Open';
    await scheduler.runSweep();

    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED })]);
    expect((await stored()).name).toBe('The Admin Open');
  });

  it('enters a venue the feed sends none for as a fill, which closes as stated once the feed sends a venue, and writes the feed\'s venue', async () => {
    const feed = { shiftDays: 0, venue: null as string | null };
    const { scheduler, patch, overrides, stored } = await releasedSyncedEvent(feed);

    const filled = await patch({ venue: 'Pebble Beach', note: NOTE });
    feed.venue = 'Spyglass Hill';
    await scheduler.runSweep();

    expect(filled.statusCode).toBe(200);
    expect(await overrides()).toEqual([expect.objectContaining({ fact: AdminOverrideFact.EVENT_VENUE, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED })]);
    expect((await stored()).venue).toBe('Spyglass Hill');
  });

  it('writes the feed\'s held venue back at once on a correction\'s removal, and with none held queues the league\'s events sync, leaving the admin\'s venue until it runs', async () => {
    const feed = { shiftDays: 0, venue: 'Course' as string | null };
    const held = await releasedSyncedEvent(feed);
    await held.patch({ venue: 'Admin Course', note: NOTE });
    feed.venue = 'New Course';
    await held.scheduler.runSweep();
    const [heldOverride] = await held.overrides();

    const writtenBack = await held.remove(heldOverride.id);

    expect(writtenBack.statusCode).toBe(200);
    expect((await held.stored()).venue).toBe('New Course');
    expect(await held.overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);

    const unheld = await releasedSyncedEvent({ shiftDays: 0 });
    await unheld.patch({ venue: 'Admin Course', note: NOTE });
    const [unheldOverride] = await unheld.overrides();
    const queuedBefore = await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { path: ['sportLeagueId'], equals: unheld.synced.id } } });

    const synced = await unheld.remove(unheldOverride.id);

    expect(synced.statusCode).toBe(200);
    expect((await unheld.stored()).venue).toBe('Admin Course');
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { path: ['sportLeagueId'], equals: unheld.synced.id } } })).resolves.toBe(queuedBefore + 1);
  });

  it('writes the feed\'s location on the event it creates and on each move of it, and a feed that sends none leaves the stored one (#3710)', async () => {
    const feed = { shiftDays: 0, location: undefined as string | null | undefined };
    const { scheduler, stored } = await releasedSyncedEvent(feed);

    expect((await stored()).location).toBe('Monterey, California, United States');

    feed.location = 'Pebble Beach, California, United States';
    await scheduler.runSweep();
    expect((await stored()).location).toBe('Pebble Beach, California, United States');

    feed.location = null;
    await scheduler.runSweep();
    expect((await stored()).location).toBe('Pebble Beach, California, United States');
  });

  it('holds a corrected location over the feed\'s moves as an open EVENT_LOCATION correction, and closes it as agreed once the feed sends the admin\'s location (#3710)', async () => {
    const feed = { shiftDays: 0, location: undefined as string | null | undefined };
    const { scheduler, patch, overrides, stored } = await releasedSyncedEvent(feed);

    const corrected = await patch({ location: 'Carmel, California, United States', note: NOTE });
    feed.location = 'Pebble Beach, California, United States';
    await scheduler.runSweep();

    expect(corrected.statusCode).toBe(200);
    expect(zSportEventResponse.parse(corrected.json()).event.location).toBe('Carmel, California, United States');
    expect((await stored()).location).toBe('Carmel, California, United States');
    expect(await overrides()).toEqual([expect.objectContaining({ fact: AdminOverrideFact.EVENT_LOCATION, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, heldFeedValueAt: expect.any(Date) })]);

    feed.location = 'Carmel, California, United States';
    await scheduler.runSweep();

    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED })]);
  });

  it('enters a location the feed sends none for as a fill, which the feed\'s first location replaces, closing it as stated (#3710)', async () => {
    const feed = { shiftDays: 0, location: null as string | null };
    const { scheduler, patch, overrides, stored } = await releasedSyncedEvent(feed);

    const filled = await patch({ location: 'Monterey, California', note: NOTE });
    feed.location = 'Pebble Beach, California, United States';
    await scheduler.runSweep();

    expect(filled.statusCode).toBe(200);
    expect(await overrides()).toEqual([expect.objectContaining({ fact: AdminOverrideFact.EVENT_LOCATION, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED })]);
    expect((await stored()).location).toBe('Pebble Beach, California, United States');
  });

  it('offers a location correction\'s removal as writing the feed\'s held location, and writes it back at once on removal (#3710)', async () => {
    const feed = { shiftDays: 0, location: undefined as string | null | undefined };
    const { scheduler, patch, overrides, stored, remove, admin } = await releasedSyncedEvent(feed);
    await patch({ location: 'Carmel, California', note: NOTE });
    feed.location = 'Pebble Beach, California, United States';
    await scheduler.runSweep();
    const [held] = await overrides();

    const read = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${held.id}`, headers: withoutJsonBodyHeaders(admin.headers) });
    const removed = await remove(held.id);

    expect(zAdminOverrideResponse.parse(read.json()).adminOverride.actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'REMOVE_OVERRIDE', removal: 'WRITES_HELD_FEED_VALUE', feedValue: { fact: AdminOverrideFact.EVENT_LOCATION, location: 'Pebble Beach, California, United States' } })]));
    expect(removed.statusCode).toBe(200);
    expect((await stored()).location).toBe('Pebble Beach, California, United States');
    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
  });

  it('refuses a synced event\'s location change with a note of only spaces with 400, opening no override (#4637)', async () => {
    const { patch, overrides } = await releasedSyncedEvent({ shiftDays: 0 });

    const blank = await patch({ location: 'Carmel, California', note: '   ' });

    expect(blank.statusCode).toBe(400);
    expect(await overrides()).toEqual([]);
  });

  it('refuses a synced event\'s settings save whose note comes with no new name, venue or location with 422 ADMIN_OVERRIDE_NOTE_UNUSED, opening no override (#4653)', async () => {
    const { patch, overrides, stored } = await releasedSyncedEvent({ shiftDays: 0 });
    const held = await stored();

    const noted = await patch({ note: NOTE });

    expect([noted.statusCode, zErrorEnvelope.parse(noted.json()).error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_UNUSED']);
    expect(await overrides()).toEqual([]);
    expect(await stored()).toEqual(held);
  });

  it('refuses a synced event\'s location change without a note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED and a cleared location with 422 ADMIN_OVERRIDE_REMOVE_TO_CLEAR, opening no override (#3710)', async () => {
    const { patch, overrides, stored, event, admin } = await releasedSyncedEvent({ shiftDays: 0 });

    const noNote = await patch({ location: 'Carmel, California' });
    const cleared = await patch({ location: null, note: NOTE });
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect([noNote.statusCode, zErrorEnvelope.parse(noNote.json()).error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect([cleared.statusCode, zErrorEnvelope.parse(cleared.json()).error.code]).toEqual([422, 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR']);
    // The event's read offers the location's entry as the write took it (#3894): a note, and no clear.
    expect(zSportEventResponse.parse(read.json()).event.factEntries?.location).toEqual({ refusal: null, noteRequired: true, clearable: false });
    expect(await overrides()).toEqual([]);
    expect((await stored()).location).toBe('Monterey, California, United States');
  });

  it('refuses a name its competition gives with 422 EVENT_NAME_SET_BY_COMPETITION and reads it so, a change without a note with 422 and a venue sent as held with 409 ADMIN_OVERRIDE_SAME_AS_FEED, and opens no override', async () => {
    const { synced, patch, overrides, event, admin } = await releasedSyncedEvent({ shiftDays: 0 });
    const prisma = getPrisma();
    const noNote = await patch({ venue: 'Admin Course' });
    const asHeld = await patch({ venue: (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { venue: true } })).venue, note: NOTE });
    const competition = await prisma.sportLeagueCompetition.findFirstOrThrow({ where: { sportLeagueId: synced.id, leaguePhase: 'REGULAR' }, select: { id: true } });
    await prisma.sportLeagueCompetition.update({ where: { id: competition.id }, data: { name: 'The Tour Championship' } });

    const refused = await patch({ name: 'The Admin Open', note: NOTE });
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect([noNote.statusCode, zErrorEnvelope.parse(noNote.json()).error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect([asHeld.statusCode, zErrorEnvelope.parse(asHeld.json()).error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect([refused.statusCode, zErrorEnvelope.parse(refused.json()).error.code]).toEqual([422, 'EVENT_NAME_SET_BY_COMPETITION']);
    expect(zSportEventResponse.parse(read.json()).event.nameSetBy).toBe(EventNameSetBy.COMPETITION);
    // The read offers each entry exactly as the write answered it (#3894): the name refused with the
    // write's code, the venue needing the note the write asked for.
    expect(zSportEventResponse.parse(read.json()).event.factEntries).toMatchObject({
      name: { refusal: zErrorEnvelope.parse(refused.json()).error.code },
      venue: { refusal: null, noteRequired: noNote.statusCode === 422 },
    });
    expect(await overrides()).toEqual([]);
  });

  it('refuses a name its slot definition gives, a bowl\'s in a competition that makes an event per slot, with 422 EVENT_NAME_SET_BY_SLOT_DEFINITION and reads it so, opening no override', async () => {
    const { synced, patch, overrides, event, admin } = await releasedSyncedEvent({ shiftDays: 0 });
    const prisma = getPrisma();
    await prisma.sportLeagueCompetition.updateMany({ where: { sportLeagueId: synced.id, leaguePhase: 'REGULAR' }, data: { eventGrouping: 'EVENT_PER_SLOT' } });
    await prisma.sportLeagueCompetitionSlot.updateMany({ where: { sportLeagueId: synced.id }, data: { name: 'The Granddaddy Bowl' } });

    const refused = await patch({ name: 'The Admin Bowl', note: NOTE });
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect([refused.statusCode, zErrorEnvelope.parse(refused.json()).error.code]).toEqual([422, 'EVENT_NAME_SET_BY_SLOT_DEFINITION']);
    expect(zSportEventResponse.parse(read.json()).event.nameSetBy).toBe(EventNameSetBy.SLOT_DEFINITION);
    expect(zSportEventResponse.parse(read.json()).event.factEntries?.name.refusal).toBe(zErrorEnvelope.parse(refused.json()).error.code);
    expect(await overrides()).toEqual([]);
  });
});

describe('the events sync\'s write of a listed league\'s events, in statements (#3285)', () => {
  /** A synced league with `count` events linked to the provider, and the sync's list of them as stored. */
  async function listedEvents(count: number) {
    const league = await golfLeague();
    const startDate = new Date(Date.UTC(2027, 5, 10, 12));
    const events = [];
    for (let index = 0; index < count; index += 1) {
      events.push(await linkedProviderEvent(getPrisma(), { providerCode: ProviderCode.BALLDONTLIE, externalId: `pinned-${randomUUID()}`, name: `Pinned Open ${String(index)}`, startDate, sportLeagueId: league.id }));
    }
    const listed = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true, name: true, startDate: true, providerMappings: { select: { externalId: true } } }, orderBy: { name: 'asc' } });
    const providerEvents = (venues: ReadonlyMap<number, string> = new Map()) => listed.map((event, index) => ({
      externalId: expectExternalId(event.providerMappings), idKind: ProviderEventIdKind.EVENT, name: event.name, venue: venues.get(index) ?? null, location: null, startDate: event.startDate, end: null, rounds: 4, providerSlots: [],
    }));
    const write = async (venues?: ReadonlyMap<number, string>) => (await recordStatements(() => integrationJobUnitOfWork(getAppPrisma()).run(() => integrationSportEventServices().sportEvents.keepProviderEventsCurrent({ sportLeagueId: league.id, providerCode: ProviderCode.BALLDONTLIE, providerEvents: providerEvents(venues) })))).statements.length;
    expect(events).toHaveLength(count);
    return { write };
  }

  function expectExternalId(mappings: ReadonlyArray<{ externalId: string }>): string {
    const mapping = mappings.at(0);
    if (mapping === undefined) throw new Error('A linked event has its provider mapping.');
    return mapping.externalId;
  }

  it('costs the same statements for an unchanged list of 2 events as of 20, one lock of the events the feed changes, and a fixed number more for each', async () => {
    const two = await listedEvents(2);
    const twenty = await listedEvents(20);
    // The first write settles what the list states; each one after it is measured.
    await two.write();
    await twenty.write();

    const unchangedTwo = await two.write();
    const unchangedTwenty = await twenty.write();
    const oneChanged = await twenty.write(new Map([[0, 'First Course']]));
    const twoChanged = await twenty.write(new Map([[0, 'Second Course'], [1, 'First Course']]));

    expect(unchangedTwenty).toBe(unchangedTwo);
    expect(oneChanged - unchangedTwenty).toBeGreaterThan(0);
    // The changed events are locked in one statement, in id order (#3005); each costs the same after it.
    expect(twoChanged - oneChanged).toBe(oneChanged - unchangedTwenty - 1);
  });
});

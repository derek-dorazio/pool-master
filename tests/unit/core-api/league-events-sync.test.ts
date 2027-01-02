import type { SeasonSlate } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { allReadSlate, unreadGameOf } from '../../support/feed-rows';
import { expect } from '@jest/globals';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { syncRunOutcome } from '../../support/sync-run-payload';
import { randomUUID } from 'node:crypto';
import type { SyncableSportLeagueSeason } from '@poolmaster/shared/db';
import type { RatingWeekSlot } from '../../../packages/core-api/src/modules/player-ratings/rating-facts-reader';
import {
  JobStartedAs,
  CodedError, AdminOverrideCloseReason,
  BackgroundJobStatus,
  BackgroundJobType,
  CompetitionFormat,
  ProviderCode,
  type ProviderRowRef,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  ProviderSyncStart,
  JobTrigger,
  Sport,
  SportEventParticipantStatus,
  ProviderEventIdKind,
  ProviderSeasonType,
  type ProviderDateSpan,
  type ProviderTimedStart,
  SyncWriteDisposition,
  SyncWriteSubject,
  StartPrecision,
  SeasonScheduleState,
  JobErrorType,
  SyncRowFailureReason,
  type ProviderPlace,
} from '@poolmaster/shared/domain';
import { emptySyncWriteDiagnostics, type FailedSyncRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import type { SeasonScheduleFeedWrite, SeasonScheduleStateService } from '../../../packages/core-api/src/modules/sport-catalog/season-schedule-state-service';
import { type CoveredEventUnlisted, type ProviderEventsKeptCurrent, type ProviderSeasonImport, type SlotCheck, type SportEventService } from '../../../packages/core-api/src/modules/events/service';
import type { ProviderParticipant, ProviderRegularSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, withTestJobStart, viaSweep, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { inMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { inPartsWithItems } from '../../support/fetch-then-write';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { post, reg } from '../../support/provider-places';
import { mockFn } from '../../support/mock-fn';
import { type ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { expectDefined } from '../../support/expect-defined';
import { SyncLeagueEventsOf, syncLeagueEventsJob } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { endOfAnswer, jobsOfAnswer } from '../../support/job-answers';
import { syncedBy, eventsMappingOf } from '../../support/selected-mapping';
import { NO_WEEK_POLLS } from '../../support/week-polls';
import type { WholeSportLeague } from '../../support/sport-league-reads';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import type { FirstGameRead } from '../../../packages/core-api/src/modules/events/season-first-game-read';

/** A Season import that met no root admin's start fill (#3498). */
const NO_START_FILLS = { flags: [], closedOverrideIds: [], met: [] };

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406): the factory mapping's. */
const PROVIDER_ROW_ID = 'provider-bdl';
/** The Provider row the league's mapping joins, which its findings name (#3421). */
const PROVIDER_ROW = { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };

// A sport league's events sync (#1819, #2003): what its job does with the provider's events for
// each Season it reads, the run it records, how a failure ends it, and the two triggers (the
// schedule and an admin's Sync now) that queue it. The job runs on the real runner over the
// in-memory job table. That the import creates DRAFT events in the Season, linked, and skips what
// exists is importProviderSeason's, proved in sport-event-service.test.ts and against Postgres in
// synced-event-creation.integration.ts.

const NOW = new Date('2026-11-13T12:00:00Z');

/** What each `importProviderSeason` call was handed. */
const importInputs = (sportEvents: { importProviderSeason: { mock: { calls: Array<Parameters<SportEventService['importProviderSeason']>> } } }) =>
  sportEvents.importProviderSeason.mock.calls.map(([input]) => input);

/** A league's Seasons as the sync reads them: last season, this one (current) and the next. */
function seasonsOf(overrides: Partial<Record<'last' | 'current' | 'next', Partial<SyncableSportLeagueSeason>>> = {}) {
  const season = (year: number, extra: Partial<SyncableSportLeagueSeason> = {}): SyncableSportLeagueSeason => ({
    id: randomUUID(),
    sportLeagueId: 'league',
    name: String(year),
    championshipYear: year,
    startsAt: new Date(Date.UTC(year, 1, 1)),
    endsAt: new Date(Date.UTC(year + 1, 0, 31)),
    providerSeasonId: String(year),
    ...extra,
  });
  return { last: season(2025, overrides.last), current: season(2026, overrides.current), next: season(2027, overrides.next) };
}

function providerEvent(externalId: string, format?: CompetitionFormat): { externalId: string; idKind: ProviderEventIdKind; name: string; venue: null; location: null; startDate: Date; end: null; providerSlots: never[]; format?: CompetitionFormat; teams?: readonly string[] } {
  return { externalId, idKind: ProviderEventIdKind.EVENT, name: `Event ${externalId}`, venue: null, location: null, startDate: new Date('2026-12-01T00:00:00Z'), end: null, providerSlots: [], ...(format !== undefined && { format }) };
}

function created(name: string): ProviderSeasonImport['created'][number] {
  return { event: { id: randomUUID(), name } } as ProviderSeasonImport['created'][number];
}

type ListSeasonEvents = jest.Mock<Promise<Omit<SeasonSlate, 'rows'> & { rows: Array<ReturnType<typeof providerEvent>> }>, [string, string]>;

/** The source resolves a sync asked, each as its question, source and subject, in the order asked (#2979). */
const SOURCE_RESOLVES = [
  'resolveOfLeagueOfProvider', 'resolveOfLeagueOfProviderNotSeenSince', 'resolveValuesOfProvider', 'resolveValuesWithoutEventOfProvider',
  'resolveSlotsOfProvider', 'resolveSeasonValueOfProviderExceptSlots', 'resolveSeasonEventsOfProviderExceptValues',
] as const;
type SourceResolve = typeof SOURCE_RESOLVES[number];

type SourceResolveSubject = { kind: ProviderSyncFindingKind; sportLeagueId: string };

function sourceResolvesOf(findings: Record<SourceResolve, { mock: { calls: ReadonlyArray<readonly [ProviderRowRef, SourceResolveSubject]>; invocationCallOrder: readonly number[] } }>): Array<[SourceResolve, ProviderRowRef, SourceResolveSubject]> {
  return SOURCE_RESOLVES
    .flatMap((question) => findings[question].mock.calls.map((call, index) => ({ question, call, order: findings[question].mock.invocationCallOrder[index] })))
    .sort((one, other) => one.order - other.order)
    .map(({ question, call }) => [question, call[0], call[1]]);
}

function build(options: {
  leagues: WholeSportLeague[];
  /** Each league's Seasons, by league id; omitted, `seasonsOf()` for every league. */
  seasons?: Map<string, SyncableSportLeagueSeason[]>;
  listSeasonEvents?: ListSeasonEvents;
  /** The league's teams its provider lists; none when omitted. */
  teams?: ProviderParticipant[];
  /** The weeks a short rating window names, newest first; none when omitted. */
  ratingWeeks?: RatingWeekSlot[];
  /** The read of each calendar-week competition's first game; it reads none unless given. */
  firstGamesRead?: () => Promise<FirstGameRead[]>;
  /** The teams of that list that could not be read; none when omitted. */
  unreadTeams?: FailedSyncRow[];
  /** The regular-season games of any week asked for that could not be read; none when omitted. */
  unreadRegularSeasonGames?: FailedSyncRow[];
  /** The regular-season games the provider lists in any week asked for; none when omitted. */
  regularSeasonGames?: ProviderRegularSeasonGame[];
  /** Whether the Season already has team rows; none when omitted. */
  hasSeasonTeams?: boolean;
  importProviderSeason?: jest.Mock;
  keepProviderEventsCurrent?: jest.Mock;
  /** The covered events the feed no longer lists; none when omitted. */
  coveredUnlisted?: CoveredEventUnlisted[];
  /** The slot codes due a timed start read (#2781); none when omitted. */
  timedStartCodes?: string[];
  /** False leaves queued jobs waiting until the test drains the runner. */
  wakes?: boolean;
  now?: Date;
  /** True leaves the sync on its own clock, the real one, rather than `now`. */
  ownClock?: boolean;
  /** What the feed states of each Season's schedule (#2644); null (not saying) when omitted. */
  scheduleState?: SeasonScheduleState;
  /** What the schedule's owner answers it wrote for the feed's statement; null when omitted. */
  fromFeed?: (incoming: SeasonScheduleState | null) => SeasonScheduleFeedWrite | null;
  /** The Seasons whose championship year has begun to close (#4017); none when omitted. */
  closedSeasonIds?: readonly string[];
}) {
  const now = options.now ?? NOW;
  const jobs = inMemoryBackgroundJobs(() => now);
  const syncRuns = inMemorySyncRuns(jobs);
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
  const seasonSchedule = {
    listSeasonEvents: options.listSeasonEvents
      ?? jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>(async (sportLeagueId, providerSeasonId) => allReadSlate([providerEvent(`${sportLeagueId}-${providerSeasonId}`)])),
    listLeagueTeams: jest.fn(async (_sportLeagueId: string) => ({ rows: options.teams ?? [], failedRows: options.unreadTeams ?? [] })),
    listRegularSeasonGames: jest.fn(async (_sportLeagueId: string, _providerSeasonId: string, _span: ProviderDateSpan) => ({ rows: options.regularSeasonGames ?? [], failedRows: options.unreadRegularSeasonGames ?? [] })),
    listTimedStarts: jest.fn(async (_sportLeagueId: string, _providerCode: ProviderCode, _providerSeasonId: string, _codes: readonly string[]): Promise<ProviderTimedStart[]> => []),
    readSeasonScheduleState: jest.fn(async (_sportLeagueId: string, _providerSeasonId: string): Promise<SeasonScheduleState | null> => options.scheduleState ?? null),
  };
  const seasonTeams = {
    persistSeasonTeams: jest.fn(async (_teams: readonly ProviderParticipant[], _scope: { sportLeagueSeasonId: string; providerCode: ProviderCode; providerRowId: string; playing: ReadonlySet<string> }) => emptySyncWriteDiagnostics()),
    hasSeasonTeams: jest.fn(async (_sportLeagueSeasonId: string) => options.hasSeasonTeams ?? false),
  };
  const sportEvents = {
    importProviderSeason: options.importProviderSeason
      ?? mockFn<SportEventService['importProviderSeason']>(async ({ sportLeagueSeasonId }) => ({
        created: [created(`Open ${sportLeagueSeasonId}`)],
        skipped: [{ externalId: 'old', name: 'Old Open', reason: 'ALREADY_LINKED' }],
        unmatched: [],
        placed: [],
        unplaced: [],
        conflicted: [],
        slotsNeedingDates: null,
        slotsWithoutConferenceTeams: null,
        unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      })),
    keepProviderEventsCurrent: options.keepProviderEventsCurrent ?? jest.fn(async (): Promise<ProviderEventsKeptCurrent> => ({ changes: [], unchanged: [], settledStartEventIds: [], roundCounts: [] })),
    findCoveredEventsUnlisted: jest.fn(async (_input: { sportLeagueSeasonId: string; sportLeagueProviderMappingId: string; providerEvents: readonly unknown[] }): Promise<CoveredEventUnlisted[]> => options.coveredUnlisted ?? []),
    timedStartCodesOf: jest.fn(async (_input: { timeZone: string; sportLeagueSeasonId: string; sportLeagueProviderMappingId: string }): Promise<string[]> => options.timedStartCodes ?? []),
  };
  const sportLeagues = {
    findSyncProvidersOf: jest.fn(async (id: string) => options.leagues.find((league) => league.id === id) ?? null),
  };
  const seasons = {
    findForSync: jest.fn(async (sportLeagueId: string) => options.seasons?.get(sportLeagueId) ?? []),
    findSeasonForSync: jest.fn(async (at: { sportLeagueId: string; sportLeagueSeasonId: string }) => (options.seasons?.get(at.sportLeagueId) ?? []).find((each) => each.id === at.sportLeagueSeasonId) ?? null),
  };
  const findings = {
    raise: mockFn<ProviderSyncFindingService['raise']>(async () => undefined),
    raiseOfProvider: mockFn<ProviderSyncFindingService['raiseOfProvider']>(async () => undefined),
    resolveOfLeagueOfProvider: mockFn<ProviderSyncFindingService['resolveOfLeagueOfProvider']>(async () => 0),
    resolveOfLeagueOfProviderNotSeenSince: mockFn<ProviderSyncFindingService['resolveOfLeagueOfProviderNotSeenSince']>(async () => 0),
    resolveValuesOfProvider: mockFn<ProviderSyncFindingService['resolveValuesOfProvider']>(async () => 0),
    resolveValuesWithoutEventOfProvider: mockFn<ProviderSyncFindingService['resolveValuesWithoutEventOfProvider']>(async () => 0),
    resolveSlotsOfProvider: mockFn<ProviderSyncFindingService['resolveSlotsOfProvider']>(async () => 0),
    resolveSeasonValueOfProviderExceptSlots: mockFn<ProviderSyncFindingService['resolveSeasonValueOfProviderExceptSlots']>(async () => 0),
    resolveSeasonEventsOfProviderExceptValues: mockFn<ProviderSyncFindingService['resolveSeasonEventsOfProviderExceptValues']>(async () => 0),
    escalateOfProvider: mockFn<ProviderSyncFindingService['escalateOfProvider']>(async () => 0),
    checkRunOutcome: mockFn<ProviderSyncFindingService['checkRunOutcome']>(async () => undefined),
    raiseOverrideFlags: mockFn<ProviderSyncFindingService['raiseOverrideFlags']>(async () => undefined),
    resolveOfClosedOverrides: mockFn<ProviderSyncFindingService['resolveOfClosedOverrides']>(async () => 0),
  };
  const seasonScheduleStates = { fromFeed: mockFn<SeasonScheduleStateService['fromFeed']>(async (_season, incoming) => options.fromFeed?.(incoming) ?? null) };
  const slotStatuses = { cancelUnplayedWeek: jest.fn(async (_seasonSlotId: string) => true) };
  const logger = fakeLogger();
  const seasonRows = { lockForWrite: jest.fn(async (_sportLeagueSeasonId: string) => undefined) };
  const runLedger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, options.ownClock ? () => new Date() : () => now, undefined, { ...findings, checkEvent: jest.fn(async () => undefined) });
  // The sync runs as its job; Sync now's job is built in the admin route's scope (`syncNow`).
  const job = calledVia(new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: { isFrozen: async (place) => 'sportLeagueSeasonId' in place && (options.closedSeasonIds ?? []).includes(place.sportLeagueSeasonId) },
    now: () => new Date(),
    sportLeagues,
    seasons,
    seasonSchedule,
    firstGames: { read: options.firstGamesRead ?? (async () => []), write: async () => [] },
    seasonScheduleStates,
    ratingWindow: { windowSlotsNeeded: async () => options.ratingWeeks ?? [] },
    slotStatuses,
    seasonTeams,
    sportEvents,
    findings,
    seasonRows,
    runMarks: new FetchingJobRunMarks(runLedger, passThroughUnitOfWork),
    runLedger,
    weekPolls: NO_WEEK_POLLS,
    jobs: queue,
    syncNowJobs: queue.as(JobStartedAs.OWN_REQUEST),
    logger,
    ...(options.ownClock ? {} : { now: () => now }),
  }), { parts: viaJobHandler });
  // The job's parts as the runner runs them, for a test about what the job does.
  const sync = Object.assign(job, { run: (...args: Parameters<LeagueEventsSync['parts']>) => viaJobHandler(() => inPartsWithItems(job.parts(...args))) });
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, 
    unitOfWork: passThroughUnitOfWork,
    jobs,
    handlers: jobHandlers({ SYNC_LEAGUE_EVENTS: { parts: (payload, context) => job.parts(payload, context) } }),
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
  if (options.wakes !== false) queue.wakes(runner);
  // What the sync tick queues for the leagues' events syncs: one scheduled job each.
  const queueScheduled = () => viaSweep(() => queue.enqueueAll(options.leagues
    .filter((league) => eventsMappingOf(league) !== null && league.isActive)
    .map((league) => syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, {}))));
  // What the admin route does with Sync now's job (#3152): queues it under the route's ADMIN start.
  const syncNow = (input: { sportLeagueId: string; sportLeagueSeasonId?: string; requestedByUserId: string }) => {
    const { requestedByUserId, ...asked } = input;
    return withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: requestedByUserId }, async () => queue.enqueueRequestReturning(await sync.syncNowJob(asked)));
  };
  return { sync, syncNow, queueScheduled, runner, jobs, syncRuns, seasonRows, seasonSchedule, seasonScheduleStates, seasonTeams, sportEvents, findings, sourceResolves: () => sourceResolvesOf(findings), logger, slotStatuses };
}

/** A lease renewal for a try that still holds its claim. */
const stillHeld = () => Promise.resolve(true);

/** A synced league with last, this and next Season, this one current; `seasons` holds them by league. */
function syncedLeague(seasons: Map<string, SyncableSportLeagueSeason[]>, overrides: Partial<WholeSportLeague> = {}, own = seasonsOf()): WholeSportLeague {
  const league = buildSportLeague({
    id: randomUUID(),
    name: 'PGA TOUR',
    syncProviders: syncedBy(buildProviderMapping({ providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR' })),
    currentSeasonId: own.current.id,
    ...overrides,
  });
  seasons.set(league.id, [own.last, own.current, own.next].map((season) => ({ ...season, sportLeagueId: league.id })));
  return league;
}

describe('LeagueEventsSync', () => {
  describe('a scheduled run', () => {
    it('in January the sync still reads the NFL Season being played, which began the autumn before, rather than reading by calendar year', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      // The 2026 NFL Season runs from September 2026 to the Super Bowl in February 2027.
      const nflSeasons = seasonsOf({
        last: { name: '2025', championshipYear: 2025, startsAt: new Date('2025-09-01T00:00:00Z'), endsAt: new Date('2026-02-28T23:59:59Z'), providerSeasonId: '2025' },
        current: { name: '2026', championshipYear: 2026, startsAt: new Date('2026-09-01T00:00:00Z'), endsAt: new Date('2027-02-28T23:59:59Z'), providerSeasonId: '2026' },
        next: { name: '2027', championshipYear: 2027, startsAt: new Date('2027-09-01T00:00:00Z'), endsAt: new Date('2028-02-28T23:59:59Z'), providerSeasonId: '2027' },
      });
      const nfl = syncedLeague(seasons, { name: 'NFL' }, nflSeasons);
      const { sync, seasonSchedule } = build({ leagues: [nfl], seasons, now: new Date('2027-01-15T12:00:00Z') });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nfl.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      // The playoffs under way in January 2027 are the 2026 Season's: it is read first, by its own id.
      expect(seasonSchedule.listSeasonEvents.mock.calls.map(([, providerSeasonId]) => providerSeasonId)).toEqual(['2026', '2027']);
    });

  });

  describe('a Season\'s schedule as the feed states it (#2644)', () => {
    it('hands each read Season\'s stated schedule to its owner as the feed\'s, and a provider that does not say hands it nothing to write', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const league = syncedLeague(seasons, {}, own);
      const stated = build({ leagues: [league], seasons, scheduleState: SeasonScheduleState.COMPLETE });

      await stated.sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(stated.seasonSchedule.readSeasonScheduleState.mock.calls).toEqual([[league.id, own.current.providerSeasonId], [league.id, own.next.providerSeasonId]]);
      expect(stated.seasonScheduleStates.fromFeed.mock.calls).toEqual([
        [{ sportLeagueId: league.id, sportLeagueSeasonId: own.current.id }, SeasonScheduleState.COMPLETE, { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }],
        [{ sportLeagueId: league.id, sportLeagueSeasonId: own.next.id }, SeasonScheduleState.COMPLETE, { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }],
      ]);
      expect([stated.findings.raiseOverrideFlags.mock.calls, stated.findings.resolveOfClosedOverrides.mock.calls]).toEqual([[], []]);
    });

    it('flags a root admin\'s fill the feed replaced and resolves one it closed, naming no event, with a change row for each override it met', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const league = syncedLeague(seasons, {}, own);
      let call = 0;
      const { sync, findings, syncRuns } = build({
        leagues: [league],
        seasons,
        scheduleState: SeasonScheduleState.INCOMPLETE,
        fromFeed: (incoming) => {
          call += 1;
          return call === 1
            ? { from: SeasonScheduleState.COMPLETE, to: incoming, override: { id: 'replaced', outcome: { decision: 'CLOSE_ENTRY_AND_WRITE', effect: { overrideId: 'replaced', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: SeasonScheduleState.COMPLETE }, flag: 'ADMIN_FILL_REPLACED' } } }
            : { from: SeasonScheduleState.INCOMPLETE, to: incoming, override: { id: 'agreed', outcome: { decision: 'CLOSE_ENTRY_AGREED', effect: { overrideId: 'agreed', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: null }, flag: null } } };
        },
      });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOverrideFlags.mock.calls).toEqual([[{ sportLeagueId: league.id, sportEventId: null, flags: [{ overrideId: 'replaced', flag: 'ADMIN_FILL_REPLACED' }] }]]);
      expect(findings.resolveOfClosedOverrides.mock.calls).toEqual([[['replaced']], [['agreed']]]);
      const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: { rows: Array<{ adminOverrideId?: string; entityType: string; disposition: string; internalId?: string; before?: unknown; after?: unknown }> } };
      expect(details.writeDiagnostics.rows.filter((row) => row.entityType === SyncWriteSubject.ADMIN_OVERRIDE).map(({ adminOverrideId, disposition, internalId, before, after }) => [adminOverrideId, disposition, internalId, before, after])).toEqual([
        ['replaced', SyncWriteDisposition.ENTRY_REPLACED, own.current.id, { scheduleState: SeasonScheduleState.COMPLETE }, { scheduleState: SeasonScheduleState.INCOMPLETE }],
        ['agreed', SyncWriteDisposition.ENTRY_AGREED, own.next.id, { scheduleState: SeasonScheduleState.INCOMPLETE }, { scheduleState: SeasonScheduleState.INCOMPLETE }],
      ]);
    });
  });

  describe('Sync now', () => {
    it('queues the league\'s sync for the one Season asked, by the admin, and answers the queued job', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { syncNow, jobs } = build({ leagues: [pga], seasons, wakes: false });
      const adminId = randomUUID();

      const job = await syncNow({ sportLeagueId: pga.id, sportLeagueSeasonId: own.next.id, requestedByUserId: adminId });

      expect(job).toMatchObject({ type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: pga.id });
      expect(jobs.rows.map((row) => [row.payload, row.trigger, row.startedByUserId])).toEqual([
        [{ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.next.id }, JobTrigger.ADMIN, adminId],
      ]);
    });

    it('names no Season when none is asked, so the job reads the current Season and every later one', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { syncNow, jobs } = build({ leagues: [pga], seasons, wakes: false });

      await syncNow({ sportLeagueId: pga.id, requestedByUserId: randomUUID() });

      expect(jobs.rows[0]?.payload).toEqual({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id });
    });

    it('answers the job already waiting for the league\'s same Seasons rather than queueing a second', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { syncNow, jobs, queueScheduled } = build({ leagues: [pga], seasons, wakes: false });
      await queueScheduled();
      const waiting = jobs.rows[0];

      const job = await syncNow({ sportLeagueId: pga.id, requestedByUserId: randomUUID() });

      expect(job.id).toBe(waiting.id);
      expect(jobs.rows).toHaveLength(1);
    });

    it('queues a job of its own for a named Season while the scheduled sync waits, so last season is not dropped', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { syncNow, jobs, queueScheduled } = build({ leagues: [pga], seasons, wakes: false });
      await queueScheduled();
      const waiting = jobs.rows[0];

      const job = await syncNow({ sportLeagueId: pga.id, sportLeagueSeasonId: own.last.id, requestedByUserId: randomUUID() });

      expect(job.id).not.toBe(waiting.id);
      expect(job.payload).toMatchObject({ sportLeagueSeasonId: own.last.id });
      expect(jobs.rows.map((row) => row.trigger)).toEqual([JobTrigger.SCHEDULE, JobTrigger.ADMIN]);
    });

    it('refuses a league that does not exist with SPORT_LEAGUE_NOT_FOUND and one no provider syncs with SPORT_LEAGUE_NOT_SYNCED', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const unsynced = syncedLeague(seasons, { syncProviders: [] });
      const { syncNow, jobs } = build({ leagues: [unsynced], seasons });

      await expect(syncNow({ sportLeagueId: randomUUID(), requestedByUserId: randomUUID() }))
        .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
      await expect(syncNow({ sportLeagueId: unsynced.id, requestedByUserId: randomUUID() }))
        .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED' });
      expect(jobs.rows).toHaveLength(0);
    });

    it('answers the events sync of one Season a removed event correction asks for, with its provider, and no job where the provider has no id for the Season (#3285)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf({ next: { providerSeasonId: null } });
      const pga = syncedLeague(seasons, {}, own);
      const { sync } = build({ leagues: [pga], seasons, wakes: false });

      // The removal is a root admin's action: its job start is the admin's.
      const asked = (sportLeagueSeasonId: string) => withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: randomUUID() }, () => sync.seasonSyncOf(pga.id, sportLeagueSeasonId));
      const current = await asked(own.current.id);
      const unmapped = await asked(own.next.id);

      expect([current?.providerCode, current?.job?.payload]).toEqual([ProviderCode.BALLDONTLIE, { of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }]);
      expect(unmapped).toEqual({ providerCode: ProviderCode.BALLDONTLIE, job: null });
    });

    it('answers no events sync for a league that does not exist, one no provider syncs, or a Season that is not the league\'s (#3285)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const unsynced = syncedLeague(seasons, { syncProviders: [] });
      const { sync } = build({ leagues: [pga, unsynced], seasons, wakes: false });

      await expect(Promise.all([
        sync.seasonSyncOf(randomUUID(), own.current.id),
        sync.seasonSyncOf(unsynced.id, own.current.id),
        sync.seasonSyncOf(pga.id, randomUUID()),
      ])).resolves.toEqual([null, null, null]);
    });

    it('refuses a Season that is not the league\'s with 404 SPORT_LEAGUE_SEASON_NOT_FOUND and one the provider has no id for with 409 SPORT_LEAGUE_SEASON_NOT_MAPPED, queueing nothing', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf({ next: { providerSeasonId: null } });
      const pga = syncedLeague(seasons, {}, own);
      const { syncNow, jobs } = build({ leagues: [pga], seasons, wakes: false });

      await expect(syncNow({ sportLeagueId: pga.id, sportLeagueSeasonId: randomUUID(), requestedByUserId: randomUUID() }))
        .rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_FOUND' });
      await expect(syncNow({ sportLeagueId: pga.id, sportLeagueSeasonId: own.next.id, requestedByUserId: randomUUID() }))
        .rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_MAPPED' });
      expect(jobs.rows).toHaveLength(0);
    });
  });

  describe('a Season whose championship year has begun to close (#4017)', () => {
    /** Each change row of the last run, as its subject, disposition and provider id. */
    const rowsOf = ({ syncRuns }: ReturnType<typeof build>) => (syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: { rows: Array<{ entityType: string; disposition: string; externalId?: string; internalId?: string }> } })
      .writeDiagnostics.rows.map((row) => [row.entityType, row.disposition, row.externalId ?? row.internalId]);

    it('writes none of its teams, events or schedule state, naming each in a YEAR_CLOSED row, while the next Season\'s are written as ever', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const lakers: ProviderParticipant = { providerCode: ProviderCode.BALLDONTLIE, externalId: '14', sport: Sport.BASKETBALL, name: 'Lakers', status: SportEventParticipantStatus.ACTIVE };
      const world = build({ leagues: [nba], seasons, teams: [lakers], scheduleState: SeasonScheduleState.COMPLETE, closedSeasonIds: [own.current.id] });

      await world.sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(world.seasonTeams.persistSeasonTeams.mock.calls.map(([, scope]) => scope.sportLeagueSeasonId)).toEqual([own.next.id]);
      expect(importInputs(world.sportEvents).map((input) => input.sportLeagueSeasonId)).toEqual([own.next.id]);
      expect(world.sportEvents.keepProviderEventsCurrent.mock.calls).toEqual([[expect.objectContaining({ providerEvents: [providerEvent(`${nba.id}-2027`)] })]]);
      expect(world.seasonScheduleStates.fromFeed).toHaveBeenCalledTimes(1);
      expect(rowsOf(world)).toEqual([
        [SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM, SyncWriteDisposition.YEAR_CLOSED, '14'],
        [SyncWriteSubject.SPORT_EVENT, SyncWriteDisposition.YEAR_CLOSED, `${nba.id}-2026`],
        [SyncWriteSubject.SPORT_EVENT, SyncWriteDisposition.CREATED, expect.any(String)],
      ]);
    });

    it('makes no event of a rating week of the previous Season, naming each of the week\'s games in a YEAR_CLOSED row', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const week = { weekNumber: 3, startsAt: new Date('2025-11-03T05:00:00Z'), endsAt: new Date('2025-11-10T05:00:00Z') };
      const world = build({
        leagues: [nba], seasons, closedSeasonIds: [own.last.id],
        ratingWeeks: [{ seasonSlotId: 'old-week', sportLeagueSeasonId: own.last.id, week, event: null }],
        regularSeasonGames: [{ providerGameId: '501', startsAt: new Date('2025-11-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['10', '20'] }],
      });

      await world.sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(importInputs(world.sportEvents).map((input) => input.sportLeagueSeasonId)).not.toContain(own.last.id);
      expect(rowsOf(world)).toContainEqual([SyncWriteSubject.SPORT_EVENT, SyncWriteDisposition.YEAR_CLOSED, '501']);
    });
  });

  describe('a rating window\'s weeks (#2030, 26.4)', () => {
    const week = { weekNumber: 3, startsAt: new Date('2026-11-02T05:00:00Z'), endsAt: new Date('2026-11-09T05:00:00Z') };
    const game: ProviderRegularSeasonGame = { providerGameId: '501', startsAt: new Date('2026-11-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['10', '20'] };
    const [EVENT_2, EVENT_3, EVENT_4] = [randomUUID(), randomUUID(), randomUUID()];

    it('reads only the newest named week of the current Season, adds its games to the Season\'s slate as regular-season plays, and names its slot to the import', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const ratingWeeks = [
        { seasonSlotId: 'week-3', sportLeagueSeasonId: own.current.id, week, event: null },
        { seasonSlotId: 'week-2', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 2 }, event: null },
      ];
      const { sync, seasonSchedule, sportEvents } = build({ leagues: [nba], seasons, ratingWeeks, regularSeasonGames: [game] });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listRegularSeasonGames.mock.calls).toEqual([[nba.id, '2026', week]]);
      const [current, next] = importInputs(sportEvents);
      expect([...(current.ratingSlotIds ?? [])]).toEqual(['week-3']);
      expect(current.providerEvents.find((event) => event.externalId === '2026')?.providerSlots).toEqual([
        { place: reg(), startsAt: game.startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: game.startsAt, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['10', '20'], gameIds: ['501'] },
      ]);
      expect(next.ratingSlotIds).toBeUndefined();
    });

    it('reads a named week of the previous Season by itself, importing that week\'s games alone into that Season, and reads no week while every window is full', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const previous = build({ leagues: [nba], seasons, ratingWeeks: [{ seasonSlotId: 'old-week', sportLeagueSeasonId: own.last.id, week, event: null }], regularSeasonGames: [game] });

      await previous.sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(previous.seasonSchedule.listRegularSeasonGames.mock.calls).toEqual([[nba.id, '2025', week]]);
      expect(previous.seasonSchedule.listSeasonEvents.mock.calls.map(([, providerSeasonId]) => providerSeasonId)).toEqual(['2026', '2027']);
      const last = importInputs(previous.sportEvents).find((input) => input.sportLeagueSeasonId === own.last.id);
      expect([...(last?.ratingSlotIds ?? [])]).toEqual(['old-week']);
      expect(last?.providerEvents.map((event) => [event.externalId, event.providerSlots.length])).toEqual([['2025', 1]]);

      expect(previous.slotStatuses.cancelUnplayedWeek).not.toHaveBeenCalled();

      const full = build({ leagues: [nba], seasons });
      await full.sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });
      expect(full.seasonSchedule.listRegularSeasonGames).not.toHaveBeenCalled();
    });

    it('makes the newest week with no event, and answers the field sync of each named week whose event has no Game yet and the scores sync of each whose event has its Games, which no schedule would read, for the runner to queue with its outcome', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const ratingWeeks = [
        { seasonSlotId: 'week-4', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 4 }, event: { sportEventId: EVENT_4, hasGames: false } },
        { seasonSlotId: 'week-3', sportLeagueSeasonId: own.current.id, week, event: null },
        { seasonSlotId: 'week-2', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 2 }, event: { sportEventId: EVENT_2, hasGames: true } },
      ];
      const { sync, sportEvents } = build({ leagues: [nba], seasons, ratingWeeks, regularSeasonGames: [game], wakes: false });

      const answer = await testJobStarts.runJobHandler(() => sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE })); // as the runner runs a handler (#3152)

      expect([...(importInputs(sportEvents).at(0)?.ratingSlotIds ?? [])]).toEqual(['week-3']);
      expect(jobsOfAnswer(answer).map((request) => [request.type, request.sportEventId, request.start.trigger])).toEqual([
        [BackgroundJobType.SYNC_EVENT_FIELD, EVENT_4, JobTrigger.SYSTEM],
        [BackgroundJobType.SYNC_EVENT_SCORES, EVENT_2, JobTrigger.SYSTEM],
      ]);
    });

    it('answers no field or scores sync of a named week for a provider whose syncs start on load, whose week documents sync it when loaded', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const loaded = syncedLeague(seasons, {
        name: 'NBA',
        syncProviders: syncedBy(buildProviderMapping({ providerLeagueCode: 'nba', providerLeagueName: 'NBA', providerSyncStart: ProviderSyncStart.ON_LOAD })),
      }, own);
      const ratingWeeks = [
        { seasonSlotId: 'week-4', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 4 }, event: { sportEventId: EVENT_4, hasGames: false } },
        { seasonSlotId: 'week-2', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 2 }, event: { sportEventId: EVENT_2, hasGames: true } },
      ];
      const { sync } = build({ leagues: [loaded], seasons, ratingWeeks, regularSeasonGames: [game], wakes: false });

      const answer = await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: loaded.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SYSTEM });

      expect(jobsOfAnswer(answer)).toEqual([]);
    });

    it('follows an older named week as well as a newer one the feed never finishes (a postponed game), so the stuck week holds up no other, and makes no event when every named week has one', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const ratingWeeks = [
        { seasonSlotId: 'week-3', sportLeagueSeasonId: own.current.id, week, event: { sportEventId: EVENT_3, hasGames: true } },
        { seasonSlotId: 'week-2', sportLeagueSeasonId: own.current.id, week: { ...week, weekNumber: 2 }, event: { sportEventId: EVENT_2, hasGames: false } },
      ];
      const { sync, seasonSchedule } = build({ leagues: [nba], seasons, ratingWeeks, regularSeasonGames: [game], wakes: false });

      const answer = await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listRegularSeasonGames).not.toHaveBeenCalled();
      expect(jobsOfAnswer(answer).map((request) => [request.type, request.sportEventId])).toEqual([[BackgroundJobType.SYNC_EVENT_SCORES, EVENT_3], [BackgroundJobType.SYNC_EVENT_FIELD, EVENT_2]]);
    });
  });

  describe('a rating window\'s empty week (26.4c)', () => {
    const week = { weekNumber: 26, startsAt: new Date('2026-04-13T04:00:00Z'), endsAt: new Date('2026-04-20T04:00:00Z') };

    it('cancels an ended named week the feed lists no regular-season game in (a week after the season ends), so the next run names the next week, and makes no event for it', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const { sync, slotStatuses, sportEvents } = build({ leagues: [nba], seasons, ratingWeeks: [{ seasonSlotId: 'week-26', sportLeagueSeasonId: own.current.id, week, event: null }], regularSeasonGames: [] });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(slotStatuses.cancelUnplayedWeek.mock.calls).toEqual([['week-26']]);
      const [current] = importInputs(sportEvents);
      expect(current.providerEvents.flatMap((event) => event.providerSlots)).toEqual([]);
    });
  });

  describe('the job', () => {
    it('reads the league\'s teams once and writes the current Season\'s team list after its slate, from the teams its games name, before the import, and writes none into the next Season', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const teams: ProviderParticipant[] = [{ providerCode: ProviderCode.BALLDONTLIE, externalId: '14', sport: Sport.BASKETBALL, name: 'Lakers', status: SportEventParticipantStatus.ACTIVE }];
      const order: string[] = [];
      const { sync, seasonSchedule, seasonTeams } = build({
        leagues: [nba],
        seasons,
        teams,
        listSeasonEvents: jest.fn(async (_sportLeagueId: string, providerSeasonId: string) => { order.push(`slate ${providerSeasonId}`); return allReadSlate([{ ...providerEvent(`game-${providerSeasonId}`), teams: ['14'] }]); }),
      });
      seasonTeams.persistSeasonTeams.mockImplementation(async (_teams, scope) => { order.push(`teams ${scope.sportLeagueSeasonId}`); return emptySyncWriteDiagnostics(); });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listLeagueTeams.mock.calls).toEqual([[nba.id, own.current.providerSeasonId]]);
      expect(seasonTeams.persistSeasonTeams.mock.calls.map(([written, scope]) => [written, scope])).toEqual([
        [teams, { sportLeagueSeasonId: own.current.id, providerCode: eventsMappingOf(nba)?.providerCode, providerRowId: PROVIDER_ROW_ID, playing: new Set(['14']) }],
        [[], { sportLeagueSeasonId: own.next.id, providerCode: eventsMappingOf(nba)?.providerCode, providerRowId: PROVIDER_ROW_ID, playing: new Set(['14']) }],
      ]);
      expect(order).toEqual(['slate 2026', `teams ${own.current.id}`, 'slate 2027', `teams ${own.next.id}`]);
    });

    describe('a Season\'s teams read from its regular season when its slate names none of them', () => {
      const lakers: ProviderParticipant = { providerCode: ProviderCode.BALLDONTLIE, externalId: '14', sport: Sport.BASKETBALL, name: 'Lakers', status: SportEventParticipantStatus.ACTIVE };
      const sonics: ProviderParticipant = { providerCode: ProviderCode.BALLDONTLIE, externalId: '41', sport: Sport.BASKETBALL, name: 'SuperSonics', status: SportEventParticipantStatus.ACTIVE };
      const lakersGame: ProviderRegularSeasonGame = { providerGameId: 'g1', startsAt: new Date('2026-03-01T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['14', '2'] };
      const unsourced = (findings: ReturnType<typeof build>['findings']) => findings.raiseOfProvider.mock.calls
        .flatMap(([, found]) => found)
        .filter((found) => found.kind === ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED);

      it('reads the current Season\'s regular-season games once over its whole span when it has no team rows, and writes only the teams those games name, so a folded franchise the team list still holds gets no row', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonSchedule, seasonTeams, findings } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [lakersGame] });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(seasonSchedule.listRegularSeasonGames.mock.calls).toEqual([[nba.id, '2026', { startsAt: own.current.startsAt, endsAt: own.current.endsAt }]]);
        const [[, currentScope]] = seasonTeams.persistSeasonTeams.mock.calls;
        expect([...currentScope.playing].sort()).toEqual(['14', '2']);
        expect(unsourced(findings)).toEqual([]);
        expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED, sportLeagueId: nba.id, providerValues: ['2026'] });
      });

      it('reads no regular season again once the started Season has team rows, so the slow whole-season read runs once per Season', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonSchedule } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [lakersGame], hasSeasonTeams: true });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(seasonSchedule.listRegularSeasonGames).not.toHaveBeenCalled();
      });

      it('decides the Season\'s teams in its write by the team rows it finds then, so rows another sync wrote after the read was asked keep the read\'s teams out (#3005)', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonSchedule, seasonTeams, findings } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [lakersGame] });
        // No team rows when the provider is asked; another sync's rows are there by the write.
        seasonTeams.hasSeasonTeams.mockResolvedValueOnce(false).mockResolvedValue(true);

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(seasonSchedule.listRegularSeasonGames).toHaveBeenCalledTimes(1);
        const [[, currentScope]] = seasonTeams.persistSeasonTeams.mock.calls;
        expect([...currentScope.playing]).toEqual([]);
        expect(unsourced(findings)).toEqual([]);
        expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED, sportLeagueId: nba.id, providerValues: ['2026'] });
      });

      it('raises SEASON_TEAMS_UNSOURCED, writing no team, when the started Season\'s team rows were there at the read but are gone by the write, since no regular season was asked for (#3005)', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonSchedule, seasonTeams, findings } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [lakersGame] });
        // Team rows when the provider is asked, so no regular season is read; gone by the write.
        seasonTeams.hasSeasonTeams.mockResolvedValueOnce(true).mockResolvedValue(false);

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(seasonSchedule.listRegularSeasonGames).not.toHaveBeenCalled();
        const [[, currentScope]] = seasonTeams.persistSeasonTeams.mock.calls;
        expect([...currentScope.playing]).toEqual([]);
        expect(unsourced(findings)).toHaveLength(1);
      });

      it('reads no regular season when the slate\'s games already name a listed team', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonSchedule, seasonTeams } = build({
          leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [lakersGame],
          listSeasonEvents: jest.fn(async (_sportLeagueId: string, providerSeasonId: string) => allReadSlate([{ ...providerEvent(`slate-${providerSeasonId}`), teams: ['14'] }])),
        });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(seasonSchedule.listRegularSeasonGames).not.toHaveBeenCalled();
        expect([...seasonTeams.persistSeasonTeams.mock.calls[0][1].playing]).toEqual(['14']);
      });

      it('raises SEASON_TEAMS_UNSOURCED for the Season when neither its slate nor its regular season names any listed team, so the root admin sees a Season with no teams rather than an empty list', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf();
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, seasonTeams, findings } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [] });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(unsourced(findings)).toEqual([expect.objectContaining({ providerValue: '2026', sportLeagueId: nba.id, severity: ProviderSyncFindingSeverity.WARNING })]);
        expect([...seasonTeams.persistSeasonTeams.mock.calls[0][1].playing]).toEqual([]);
      });

      it('raises no SEASON_TEAMS_UNSOURCED, only logs, for a Season that has not started, whose schedule may not be posted yet', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const own = seasonsOf({ current: { startsAt: new Date('2026-12-01T00:00:00Z') } });
        const nba = syncedLeague(seasons, { name: 'NBA' }, own);
        const { sync, findings, logger } = build({ leagues: [nba], seasons, teams: [lakers, sonics], regularSeasonGames: [] });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(unsourced(findings)).toEqual([]);
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.leagueSync.seasonTeamsNotYetSourced' }), expect.any(String));
      });
    });

    it('reads and writes no teams when an admin syncs a past Season by its id, so the provider\'s teams of today never land in it', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, { name: 'NBA' }, own);
      const { sync, seasonSchedule, seasonTeams } = build({ leagues: [nba], seasons, teams: [] });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: nba.id, sportLeagueSeasonId: own.last.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listSeasonEvents.mock.calls.map(([, providerSeasonId]) => providerSeasonId)).toEqual(['2025']);
      expect(seasonSchedule.listLeagueTeams).not.toHaveBeenCalled();
      expect(seasonTeams.persistSeasonTeams.mock.calls.map(([written]) => written)).toEqual([[]]);
    });

    it('takes each Season\'s lock first in the unit that writes its events, before its import, its event updates and its schedule state (#3005)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { sync, sportEvents, seasonRows, seasonScheduleStates } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonRows.lockForWrite.mock.calls).toEqual([
        [own.current.id],
        [own.next.id],
      ]);
      for (const index of [0, 1]) {
        const locked = seasonRows.lockForWrite.mock.invocationCallOrder[index];
        expect(locked).toBeLessThan(sportEvents.importProviderSeason.mock.invocationCallOrder[index]);
        expect(locked).toBeLessThan(sportEvents.keepProviderEventsCurrent.mock.invocationCallOrder[index]);
        expect(locked).toBeLessThan(seasonScheduleStates.fromFeed.mock.invocationCallOrder[index]);
      }
    });

    it('imports and keeps current the current Season\'s and each later Season\'s provider events, asked for (with their timed starts) by the provider\'s Season id, the import first; last Season is not read', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { runner, seasonSchedule, sportEvents, queueScheduled } = build({ leagues: [pga], seasons, timedStartCodes: ['40'] });

      await queueScheduled();
      await runner.drain();

      expect(seasonSchedule.listSeasonEvents.mock.calls).toEqual([[pga.id, '2026'], [pga.id, '2027']]);
      const imports = importInputs(sportEvents).map(({ timedStarts: _timedStarts, ...input }) => input);
      expect(imports).toEqual([
        { sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id, providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId: eventsMappingOf(pga)?.id, providerEvents: [providerEvent(`${pga.id}-2026`)], unreadPlaces: [] },
        { sportLeagueId: pga.id, sportLeagueSeasonId: own.next.id, providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId: eventsMappingOf(pga)?.id, providerEvents: [providerEvent(`${pga.id}-2027`)], unreadPlaces: [] },
      ]);
      // Each Season's timed starts (#2781) are asked by its own provider Season id, before its import's unit of work opens (#3005).
      expect(seasonSchedule.listTimedStarts.mock.calls).toEqual([[pga.id, ProviderCode.BALLDONTLIE, '2026', ['40']], [pga.id, ProviderCode.BALLDONTLIE, '2027', ['40']]]);
      expect(seasonSchedule.listTimedStarts.mock.invocationCallOrder[1]).toBeLessThan(sportEvents.importProviderSeason.mock.invocationCallOrder[1]);
      expect(sportEvents.keepProviderEventsCurrent.mock.calls).toEqual([
        [{ sportLeagueId: pga.id, providerCode: ProviderCode.BALLDONTLIE, providerEvents: [providerEvent(`${pga.id}-2026`)], eventNames: new Map(), slateEvents: new Map() }],
        [{ sportLeagueId: pga.id, providerCode: ProviderCode.BALLDONTLIE, providerEvents: [providerEvent(`${pga.id}-2027`)], eventNames: new Map(), slateEvents: new Map() }],
      ]);
      expect(sportEvents.importProviderSeason.mock.invocationCallOrder[0]).toBeLessThan(sportEvents.keepProviderEventsCurrent.mock.invocationCallOrder[0]);
    });

    it('reads only the Season a job names, even one before the current Season', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { sync, seasonSchedule } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.last.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.ADMIN });

      expect(seasonSchedule.listSeasonEvents.mock.calls).toEqual([[pga.id, '2025']]);
    });

    it('skips a later Season the provider has no id for, reading the rest', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons, {}, seasonsOf({ next: { providerSeasonId: null } }));
      const { sync, seasonSchedule } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listSeasonEvents.mock.calls.map(([, providerSeasonId]) => providerSeasonId)).toEqual(['2026']);
    });

    it('raises one SEASON_MISSING ERROR finding when the last Season the provider has an id for has ended, and still completes its run', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons, {}, seasonsOf({ current: { providerSeasonId: null }, next: { providerSeasonId: null } }));
      const { sync, findings, syncRuns } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [{
        kind: ProviderSyncFindingKind.SEASON_MISSING,
        severity: ProviderSyncFindingSeverity.ERROR,
        sportLeagueId: pga.id,
        sportEventId: null,
        providerValue: null,
        providerValueName: null,
      }]);
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED });
    });

    it('raises a SEASON_MISSING finding naming no last Season when the provider has an id for none of the league\'s Seasons', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons, {}, seasonsOf({ last: { providerSeasonId: null }, current: { providerSeasonId: null }, next: { providerSeasonId: null } }));
      const { sync, findings, logger, seasonSchedule } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(seasonSchedule.listSeasonEvents).not.toHaveBeenCalled();
      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [expect.objectContaining({ kind: ProviderSyncFindingKind.SEASON_MISSING, sportLeagueId: pga.id })]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'events.leagueSync.seasonMissing', data: expect.objectContaining({ lastMappedSeasonId: null }) }),
        expect.any(String),
      );
    });

    it('judges whether the last mapped Season has ended by the real clock when given none of its own', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const farOff = { startsAt: new Date('2098-02-01T00:00:00Z'), endsAt: new Date('2099-01-31T00:00:00Z') };
      const pga = syncedLeague(seasons, {}, seasonsOf({ current: farOff, next: farOff }));
      const { sync, findings } = build({ leagues: [pga], seasons, ownClock: true });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalled();
    });

    it('imports each Season through the league\'s selected provider mapping, and raises one INFO SLOT_VALUE_UNMAPPED finding for each code the import could not place', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const importProviderSeason = jest.fn(async (_input: { sportLeagueProviderMappingId: string }): Promise<ProviderSeasonImport> => ({
        created: [],
        skipped: [{ externalId: 'pre-1', name: 'Preseason Week 1', reason: 'NO_SLOT' }],
        unmatched: [{ place: post(5), eventName: 'Preseason Week 1' }],
        placed: [],
        unplaced: [],
        conflicted: [],
        slotsNeedingDates: null,
        slotsWithoutConferenceTeams: null,
        unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(importProviderSeason).toHaveBeenCalledWith(expect.objectContaining({ sportLeagueProviderMappingId: eventsMappingOf(pga)?.id }));
      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [{
        kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
        severity: ProviderSyncFindingSeverity.INFO,
        sportLeagueId: pga.id,
        sportEventId: null,
        providerValue: null,
        providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 5 },
        providerValueName: 'Preseason Week 1',
      }]);
    });

    it('raises one WARNING SLOT_OUTSIDE_SEASON per placed place dated before or after the Season, none for a place inside it, and one INFO GAMES_UNPLACED keyed by the Season for the games inside it that no window held', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const at = (iso: string) => new Date(iso);
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [],
        skipped: [],
        unmatched: [],
        placed: [
          { place: reg(1), startsAt: at('2026-01-20T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2026-01-25T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Early' },
          { place: reg(2), startsAt: at('2026-03-01T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2026-03-04T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Inside' },
          { place: null, startsAt: at('2027-01-25T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2027-02-03T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Late' },
          { place: null, startsAt: at('2027-02-05T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2027-02-06T00:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Late' },
        ],
        unplaced: [
          ...['2026-12-20T17:00:00Z', '2026-12-20T21:00:00Z', '2026-12-21T01:00:00Z'].map((kickoff) => ({ place: null, startsAt: at(kickoff), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(kickoff), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Bowls' })),
          { place: null, startsAt: at('2026-12-22T01:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2026-12-22T01:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'More bowls' },
          // Last Season's bowl is not this Season's to report.
          { place: null, startsAt: at('2025-12-20T17:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at('2025-12-20T17:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, eventName: 'Old bowls' },
        ],
        conflicted: [],
        slotsNeedingDates: null,
        slotsWithoutConferenceTeams: null,
        unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings, sourceResolves } = build({ leagues: [pga], seasons, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const outside = (providerSeasonPlace: { seasonType: ProviderSeasonType; place: number } | null, eventName: string) => ({
        kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: pga.id,
        sportEventId: null,
        providerValue: null,
        ...(providerSeasonPlace === null ? {} : { providerSeasonPlace }),
        providerValueName: eventName,
      });
      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [outside({ seasonType: ProviderSeasonType.REGULAR_SEASON, place: 1 }, 'Early'), outside(null, 'Late')]);
      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [{
        kind: ProviderSyncFindingKind.GAMES_UNPLACED,
        severity: ProviderSyncFindingSeverity.INFO,
        sportLeagueId: pga.id,
        sportEventId: null,
        providerValue: '2026',
        providerValueName: 'Bowls, More bowls',
      }]);
      expect(sourceResolves().some(([, , subject]) => subject.kind === ProviderSyncFindingKind.GAMES_UNPLACED)).toBe(false);
    });

    it('resolves a Season\'s GAMES_UNPLACED once a run places every game of it, as a tournament\'s second run does once its event has the field its group games are placed by (#2241)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { sync, findings, sourceResolves } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const unplacedResolves = sourceResolves().filter(([, , subject]) => subject.kind === ProviderSyncFindingKind.GAMES_UNPLACED);
      expect(unplacedResolves.length).toBeGreaterThan(0);
      expect(unplacedResolves).toEqual(unplacedResolves.map(() => [
        'resolveValuesOfProvider', PROVIDER_ROW, { kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId: pga.id, providerValues: [expect.any(String)] },
      ]));
      expect(findings.raiseOfProvider.mock.calls.flatMap(([, raises]) => raises).some((raise) => raise.kind === ProviderSyncFindingKind.GAMES_UNPLACED)).toBe(false);
    });

    it('resolves, after a completed run of every Season it syncs, the league\'s SLOT_OUTSIDE_SEASON findings that run did not raise again, after raising the ones still outside', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { sync, findings } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const resolve = { kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, sportLeagueId: pga.id, lastSeenBefore: NOW };
      expect(findings.resolveOfLeagueOfProviderNotSeenSince).toHaveBeenCalledWith(PROVIDER_ROW, resolve);
      const resolveCall = findings.resolveOfLeagueOfProviderNotSeenSince.mock.calls.findIndex(([, subject]) => subject.kind === ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON);
      expect(Math.max(...findings.raiseOfProvider.mock.invocationCallOrder)).toBeLessThan(findings.resolveOfLeagueOfProviderNotSeenSince.mock.invocationCallOrder[resolveCall]);
    });

    it('answers one TELL_SETTLED_EVENT_START job per event whose held-back start settled, in every Season it read, for the runner to queue with its outcome (#3150, #3152)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
      const keepProviderEventsCurrent = jest.fn()
        .mockResolvedValueOnce({ changes: [], unchanged: [], settledStartEventIds: [first, second], roundCounts: [] })
        .mockResolvedValue({ changes: [], unchanged: [], settledStartEventIds: [third], roundCounts: [] });
      const { sync } = build({ leagues: [pga], seasons, keepProviderEventsCurrent });

      const answer = await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const told = jobsOfAnswer(answer).filter((request) => request.type === BackgroundJobType.TELL_SETTLED_EVENT_START);
      expect(told.map((request) => [request.payload, request.dedupeKey])).toEqual([first, second, third]
        .map((sportEventId) => [{ sportEventId }, `${BackgroundJobType.TELL_SETTLED_EVENT_START}:${sportEventId}`]));
    });

    it('a try whose outcome write fails after its run completed queues no tell job, and the retry answers the same TELL_SETTLED_EVENT_START jobs again, since it reads the settled starts from state (#3152)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons, {}, seasonsOf({ next: { providerSeasonId: null } }));
      const [first, second] = [randomUUID(), randomUUID()];
      const keepProviderEventsCurrent = jest.fn(async (): Promise<ProviderEventsKeptCurrent> => ({ changes: [], unchanged: [], settledStartEventIds: [first, second], roundCounts: [] }));
      const { sync, runner, jobs, syncRuns, queueScheduled } = build({ leagues: [pga], seasons, keepProviderEventsCurrent });
      await queueScheduled();
      const [job] = jobs.rows;
      jest.spyOn(jobs, 'enqueueAll').mockRejectedValueOnce(new Error('connection lost'));

      await runner.drain();

      expect(jobs.rows.map((row) => [row.type, row.status, row.attempts])).toEqual([[BackgroundJobType.SYNC_LEAGUE_EVENTS, BackgroundJobStatus.QUEUED, 1]]);
      expect(syncRuns.rows.map((row) => row.status)).toEqual([ProviderSyncRunStatus.COMPLETED]);
      const retried = await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: expectDefined(job).id, attempt: 2, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });
      expect(jobsOfAnswer(retried).map((request) => [request.type, request.payload, request.dedupeKey])).toEqual([first, second]
        .map((sportEventId) => [BackgroundJobType.TELL_SETTLED_EVENT_START, { sportEventId }, `${BackgroundJobType.TELL_SETTLED_EVENT_START}:${sportEventId}`]));
    });

    it('raises EVENT_START_FLAPPING for an event the feed moved again so soon after members were told that no email went, and a full run resolves those it did not raise again (#1735)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const flappingId = randomUUID();
      const keepProviderEventsCurrent = jest.fn()
        .mockResolvedValueOnce({ changes: [
          { sportEventId: flappingId, externalId: 'flapping', changed: ['startDate'], membersToldRecently: true },
          { sportEventId: randomUUID(), externalId: 'moved-once', changed: ['startDate'], membersToldRecently: false },
        ], unchanged: [], settledStartEventIds: [], roundCounts: [] })
        .mockResolvedValue({ changes: [], unchanged: [], settledStartEventIds: [], roundCounts: [] });
      const { sync, findings } = build({ leagues: [pga], seasons, keepProviderEventsCurrent });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const raised = findings.raiseOfProvider.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === ProviderSyncFindingKind.EVENT_START_FLAPPING);
      expect(raised).toEqual([{
        kind: ProviderSyncFindingKind.EVENT_START_FLAPPING,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: pga.id,
        sportEventId: flappingId,
        providerValue: 'flapping',
        providerValueName: null,
      }]);
      expect(findings.resolveOfLeagueOfProviderNotSeenSince).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_START_FLAPPING, sportLeagueId: pga.id, lastSeenBefore: NOW });
    });

    it('resolves no SLOT_OUTSIDE_SEASON finding after a run of one named Season, which another Season may still hold', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { sync, findings } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.resolveOfLeagueOfProviderNotSeenSince).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.objectContaining({ kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON }));
    });

    it('resolves no SLOT_OUTSIDE_SEASON finding after a failed run, which may not have read every place', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>()
        .mockRejectedValue(new Error('The provider answered 500'));
      const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents });

      const answer = await endOfAnswer(await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE }));

      // Every Season's read failed: not one item done, which the runner ends FAILED.
      expect(answer).toMatchObject({ itemErrors: { done: 0, failed: [{ error: 'The provider answered 500' }, { error: 'The provider answered 500' }] } });

      expect(findings.resolveOfLeagueOfProviderNotSeenSince).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.objectContaining({ kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON }));
    });

    it('raises one INFO SLOT_NAME_UNMATCHED finding for a tournament name no pattern matched and an ERROR SLOT_NAME_AMBIGUOUS or SLOT_SEASON_COMPETITION_MISSING for a name that matched more than one slot or a slot its Season has no phase for, each by its normalized name', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [],
        skipped: [],
        unmatched: [],
        placed: [],
        unplaced: [],
        conflicted: [],
        slotsNeedingDates: null,
        slotsWithoutConferenceTeams: null,
        unplacedNames: [
          { normalizedName: 'the new open', name: 'The 2027 New Open', reason: 'UNMATCHED' },
          { normalizedName: 'twin championship', name: 'Twin Championship', reason: 'AMBIGUOUS' },
          { normalizedName: 'masters tournament', name: 'Masters Tournament', reason: 'SEASON_COMPETITION_MISSING' },
        ],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: pga.id, sportEventId: null, providerValue: 'the new open', providerValueName: 'The 2027 New Open' },
        { kind: ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: pga.id, sportEventId: null, providerValue: 'twin championship', providerValueName: 'Twin Championship' },
        { kind: ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: pga.id, sportEventId: null, providerValue: 'masters tournament', providerValueName: 'Masters Tournament' },
      ]);
    });

    it('raises one INFO EVENT_ROUNDS_UNLISTED for each tournament waiting for its rounds, by its provider id, and resolves the finding of every other event the slate lists', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([providerEvent('masters'), providerEvent('open')]));
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [{ externalId: 'open', name: 'The Open', reason: 'NO_ROUNDS_LISTED' }], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: pga.id, sportEventId: null, providerValue: 'open', providerValueName: 'The Open' },
      ]);
      expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: pga.id, providerValues: ['masters'] });
    });

    it('raises a WARNING EVENT_ROUNDS_MISMATCH with the count stated for an event not made by the provider id alone and for a made one on our event too, and resolves the finding of each event whose count agrees or whose rounds were added (#3653)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const league = syncedLeague(seasons, {}, own);
      const shortened = randomUUID();
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([providerEvent('playoffs'), providerEvent('open'), providerEvent('masters'), providerEvent('draw')]));
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [{ externalId: 'playoffs', name: 'Playoffs', reason: 'ROUND_COUNT_MISMATCH' }], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
        roundCountMismatches: [{ externalId: 'playoffs', name: 'Playoffs', stated: 3, slots: 2 }],
      }));
      const keepProviderEventsCurrent = jest.fn(async (): Promise<ProviderEventsKeptCurrent> => ({
        changes: [], unchanged: [], settledStartEventIds: [],
        roundCounts: [
          { sportEventId: shortened, externalId: 'open', name: 'The Open', outcome: 'MISMATCH', stated: 3, held: 4 },
          { sportEventId: randomUUID(), externalId: 'masters', name: 'The Masters', outcome: 'AGREES', stated: 4, held: 4 },
          { sportEventId: randomUUID(), externalId: 'draw', name: 'The Draw', outcome: 'ADDED', stated: 7, held: 1 },
        ],
      }));
      const { sync, findings } = build({ leagues: [league], seasons, listSeasonEvents, importProviderSeason, keepProviderEventsCurrent });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: league.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: null, providerValue: 'playoffs', providerValueName: 'Playoffs', reasonCount: 3 },
        { kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: shortened, providerValue: 'open', providerValueName: 'The Open', reasonCount: 3 },
      ]);
      expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH, sportLeagueId: league.id, providerValues: ['masters', 'draw'] });
    });

    it('raises a root-admin WARNING EVENT_NAME_MISSING for each Season slot a slate reached that no name could make an event of, under the slot and the slate id, and resolves the Season\'s others but those still unnamed', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, {}, own);
      const unnamedSlot = randomUUID();
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [{ externalId: String(own.current.providerSeasonId), name: null, reason: 'NO_EVENT_NAME' }], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], roundCountMismatches: [],
        unnamedSlots: [{ seasonSlotId: unnamedSlot, externalId: String(own.current.providerSeasonId) }], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [nba], seasons, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: nba.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.EVENT_NAME_MISSING, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: nba.id, sportEventId: null, providerValue: own.current.providerSeasonId, providerValueName: null, seasonSlotId: unnamedSlot },
      ]);
      expect(findings.resolveSeasonValueOfProviderExceptSlots).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_NAME_MISSING, sportLeagueId: nba.id, providerValue: expectDefined(own.current.providerSeasonId), exceptSeasonSlotIds: [unnamedSlot] });
    });

    it('raises no EVENT_NAME_MISSING when every slot reached is named, and resolves every one the Season still has open', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, {}, own);
      const { sync, findings } = build({ leagues: [nba], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: nba.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.arrayContaining([expect.objectContaining({ kind: ProviderSyncFindingKind.EVENT_NAME_MISSING })]));
      expect(findings.resolveSeasonValueOfProviderExceptSlots).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_NAME_MISSING, sportLeagueId: nba.id, providerValue: expectDefined(own.current.providerSeasonId), exceptSeasonSlotIds: [] });
    });

    it('raises a root-admin WARNING EVENT_LISTED_FOR_FINISHED_SLOT for each finished slot a provider event would have taken, under the slot and the Season id, and resolves the Season\'s others but those still listed (#3505)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, {}, own);
      const finishedSlot = randomUUID();
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [{ externalId: 'nba-final', name: 'NBA Finals', reason: 'SLOT_FINISHED' }], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [],
        finishedSlotsListed: [{ seasonSlotId: finishedSlot, externalId: 'nba-final' }],
        slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [nba], seasons, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: nba.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: nba.id, sportEventId: null, providerValue: own.current.providerSeasonId, providerValueName: 'nba-final', seasonSlotId: finishedSlot },
      ]);
      expect(findings.resolveSeasonValueOfProviderExceptSlots).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT, sportLeagueId: nba.id, providerValue: expectDefined(own.current.providerSeasonId), exceptSeasonSlotIds: [finishedSlot] });
    });

    it('raises no EVENT_LISTED_FOR_FINISHED_SLOT when the feed lists no event for a finished slot, and resolves every one the Season still has open', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const nba = syncedLeague(seasons, {}, own);
      const { sync, findings } = build({ leagues: [nba], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: nba.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.arrayContaining([expect.objectContaining({ kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT })]));
      expect(findings.resolveSeasonValueOfProviderExceptSlots).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT, sportLeagueId: nba.id, providerValue: expectDefined(own.current.providerSeasonId), exceptSeasonSlotIds: [] });
    });

    it('raises EVENT_FORMAT_NOT_SCORED for each event of a format its provider does not score, INFO for one left unmade and ERROR for one already made, and resolves the other events of the Season\'s slate in one statement (#2430)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([
        providerEvent('zurich', CompetitionFormat.TEAM_SCORE), providerEvent('made', CompetitionFormat.TEAM_SCORE), providerEvent('masters', CompetitionFormat.INDIVIDUAL_SCORE),
      ]));
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [{ externalId: 'zurich', name: 'Zurich Classic', reason: 'FORMAT_NOT_SCORED' }], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [],
        unscoredFormats: [{ externalId: 'zurich', name: 'Zurich Classic', format: CompetitionFormat.TEAM_SCORE, linked: false }, { externalId: 'made', name: 'Made Classic', format: CompetitionFormat.OTHER, linked: true }], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: pga.id, sportEventId: null, providerValue: 'zurich', providerValueName: 'Zurich Classic: Team stroke play' },
        { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: pga.id, sportEventId: null, providerValue: 'made', providerValueName: 'Made Classic: Unnamed or unknown format' },
      ]);
      expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, sportLeagueId: pga.id, providerValues: ['masters'] });
    });

    it('leaves another Season\'s EVENT_FORMAT_NOT_SCORED open when a Season\'s slate names no unscored format, and a full run resolves those it did not raise again: a tournament the feed no longer sends (#2683)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { sync, findings, sourceResolves } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const formatResolves = sourceResolves().filter(([, , subject]) => subject.kind === ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED);
      // Each Season resolves only its own slate's events; none resolves the league's every other.
      expect(formatResolves.map(([question]) => question).filter((question) => question !== 'resolveValuesOfProvider' && question !== 'resolveOfLeagueOfProviderNotSeenSince')).toEqual([]);
      expect(findings.resolveOfLeagueOfProviderNotSeenSince).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, sportLeagueId: pga.id, lastSeenBefore: NOW });
    });

    it('raises a root-admin ERROR COVERED_EVENT_UNLISTED for each covered event the feed no longer lists before it starts, none for one already started, and resolves the Season\'s others but those still unlisted (#2431)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const zurich = { sportEventId: randomUUID(), externalId: 'zurich', name: 'Zurich Classic', started: false };
      const underWay = { sportEventId: randomUUID(), externalId: 'under-way', name: 'Under Way Open', started: true };
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([providerEvent('masters')]));
      const { sync, findings, sportEvents } = build({ leagues: [pga], seasons, listSeasonEvents, coveredUnlisted: [zurich, underWay] });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(sportEvents.findCoveredEventsUnlisted).toHaveBeenCalledWith({ sportLeagueSeasonId: own.current.id, sportLeagueProviderMappingId: expect.any(String), providerEvents: [providerEvent('masters')] });
      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [
        { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: pga.id, sportEventId: zurich.sportEventId, providerValue: 'zurich', providerValueName: null },
      ]);
      expect(findings.resolveValuesWithoutEventOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: pga.id, providerValues: [expectDefined(own.current.providerSeasonId)] });
      expect(findings.resolveSeasonEventsOfProviderExceptValues).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id, exceptProviderValues: ['zurich', 'under-way'] });
    });

    it('raises one Season-level COVERED_EVENT_UNLISTED, not one per event, when the feed lists no event at all for the Season, and keeps the Season\'s event findings open (#2431)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const covered = [{ sportEventId: randomUUID(), externalId: 'masters', name: 'Masters', started: false }, { sportEventId: randomUUID(), externalId: 'open', name: 'Open', started: false }];
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([]));
      const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents, coveredUnlisted: covered });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      const raised = findings.raiseOfProvider.mock.calls.flatMap(([, found]) => found).filter((found) => found.kind === ProviderSyncFindingKind.COVERED_EVENT_UNLISTED);
      expect(raised).toEqual([{ kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: pga.id, sportEventId: null, providerValue: own.current.providerSeasonId, providerValueName: null }]);
      expect(findings.resolveValuesWithoutEventOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.objectContaining({ kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED }));
      expect(findings.resolveSeasonEventsOfProviderExceptValues).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id, exceptProviderValues: ['masters', 'open'] });
    });

    it('raises no COVERED_EVENT_UNLISTED when the feed still lists every covered event, and resolves all of the Season\'s (#2431)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { sync, findings } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.arrayContaining([expect.objectContaining({ kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED })]));
      expect(findings.resolveSeasonEventsOfProviderExceptValues).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id, exceptProviderValues: [] });
      expect(findings.resolveValuesWithoutEventOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: pga.id, providerValues: [expectDefined(own.current.providerSeasonId)] });
    });

    it('resolves every open EVENT_FORMAT_NOT_SCORED of the Season\'s slate once the feed sends no format at all, raising none (#2430)', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const { sync, findings } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.arrayContaining([expect.objectContaining({ kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED })]));
      expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, sportLeagueId: pga.id, providerValues: expect.any(Array) });
    });

    it('resolves EVENT_ROUNDS_UNLISTED only for an event made or already linked, and turns an event\'s that started while it waited into a WARNING, never resolving it', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => allReadSlate([providerEvent('masters'), providerEvent('open'), providerEvent('players'), providerEvent('memorial')]));
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [],
        skipped: [
          { externalId: 'open', name: 'The Open', reason: 'ALREADY_LINKED' },
          { externalId: 'players', name: 'The Players', reason: 'ALREADY_STARTED' },
          { externalId: 'memorial', name: 'The Memorial', reason: 'SLOT_TAKEN' },
        ],
        unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents, importProviderSeason });

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.resolveValuesOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: pga.id, providerValues: ['masters', 'open'] });
      expect(findings.escalateOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, {
        kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId: pga.id, providerValues: ['players'], severity: ProviderSyncFindingSeverity.WARNING,
      });
    });

    it('raises one WARNING SLOT_CHANGED_AFTER_COMPLETED for each completed slot the feed still places a late game in, naming the slot and its event as the slot status path does, and none when there is no such event', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const changed = jest.fn<Promise<ProviderSeasonImport['changedAfterCompleted']>, []>();
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: await changed(), unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings } = build({ leagues: [pga], seasons, importProviderSeason });
      changed.mockResolvedValueOnce([{ sportEventId: 'week-5-event', seasonSlotId: 'week-5' }, { sportEventId: 'week-5-event', seasonSlotId: 'week-6' }]).mockResolvedValueOnce([]);

      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });
      await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raise.mock.calls).toEqual([[[{
        kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: pga.id, sportEventId: 'week-5-event', providerId: null, providerValue: null, providerValueName: null, seasonSlotId: 'week-5',
      }, {
        kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: pga.id, sportEventId: 'week-5-event', providerId: null, providerValue: null, providerValueName: null, seasonSlotId: 'week-6',
      }]]]);
    });

    it.each([
      { kind: ProviderSyncFindingKind.SLOT_DATES_NEEDED, field: 'slotsNeedingDates' as const },
      { kind: ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING, field: 'slotsWithoutConferenceTeams' as const },
    ])('raises one WARNING $kind about each slot the check finds wanting, resolves those it finds fine and the Season\'s finding of the earlier shape, and checks nothing for a Season with no such slot', async ({ kind, field }) => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const checked = jest.fn<Promise<SlotCheck[] | null>, []>();
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [], skipped: [], unmatched: [], placed: [], unplaced: [], conflicted: [], slotsNeedingDates: null, slotsWithoutConferenceTeams: null, [field]: await checked(), unplacedNames: [], eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, findings, sourceResolves } = build({ leagues: [pga], seasons, importProviderSeason });
      const runOnce = () => sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });
      const raisedOfKind = () => findings.raiseOfProvider.mock.calls.filter(([, raises]) => raises.some((raise) => raise.kind === kind));
      const resolvedOfKind = () => sourceResolves().filter(([, , subject]) => subject.kind === kind);

      checked.mockResolvedValueOnce([{ seasonSlotId: 'round-of-16', failing: true }, { seasonSlotId: 'final', failing: true }, { seasonSlotId: 'semifinal', failing: false }]);
      await runOnce();
      expect(raisedOfKind()).toEqual([[PROVIDER_ROW, ['round-of-16', 'final'].map((seasonSlotId) => ({
        kind, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: pga.id, sportEventId: null, seasonSlotId, providerValue: null, providerValueName: null,
      }))]]);
      expect(resolvedOfKind()).toEqual([
        ['resolveSlotsOfProvider', PROVIDER_ROW, { kind, sportLeagueId: pga.id, seasonSlotIds: ['semifinal'] }],
        ['resolveValuesOfProvider', PROVIDER_ROW, { kind, sportLeagueId: pga.id, providerValues: ['2026'] }],
      ]);

      findings.raiseOfProvider.mockClear();
      for (const question of SOURCE_RESOLVES) findings[question].mockClear();
      checked.mockResolvedValueOnce(null);
      await runOnce();
      expect(raisedOfKind()).toEqual([]);
      expect(resolvedOfKind()).toEqual([]);
    });

    it('raises no SEASON_MISSING finding while a Season the provider has an id for has not ended, and resolves the one a root admin\'s new Season answered', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { sync, findings } = build({ leagues: [pga], seasons });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(findings.raiseOfProvider).not.toHaveBeenCalled();
      expect(findings.resolveOfLeagueOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.SEASON_MISSING, sportLeagueId: pga.id });
    });

    it('records one COMPLETED EVENTS run linked to its job, with each Season\'s events it created, updated and skipped, and reports the counts as its result', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const movedId = randomUUID();
      const keepProviderEventsCurrent = jest.fn()
        .mockResolvedValueOnce({ changes: [{ sportEventId: movedId, externalId: 'moved', name: 'Moved Open', changed: ['startDate'], before: { startDate: 'then' }, after: { startDate: 'now' }, membersToldRecently: false }], unchanged: [], settledStartEventIds: [], roundCounts: [] })
        .mockResolvedValue({ changes: [], unchanged: [], settledStartEventIds: [], roundCounts: [] });
      const { runner, jobs, syncRuns, queueScheduled } = build({ leagues: [pga], seasons, keepProviderEventsCurrent });

      await queueScheduled();
      await runner.drain();

      const [job] = jobs.rows;
      const [run] = syncRuns.rows;
      expect(syncRuns.rows).toHaveLength(1);
      expect(run).toMatchObject({
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        providerName: 'BALLDONTLIE',
        eventId: null,
        kind: ProviderSyncKind.EVENTS,
        trigger: JobTrigger.SCHEDULE,
        sportLeagueId: pga.id,
        sportEventId: null,
        backgroundJobId: job.id,
        status: ProviderSyncRunStatus.COMPLETED,
        completedAt: NOW,
        outcomeCode: null,
        errorMessage: null,
        stats: { skipped: 2, alreadyStarted: 0, writeRows: 3, writeUnchanged: 0, writeCreated: 2, writeUpdated: 1, writeDeleted: 0 },
        changedCount: 3,
        errorCount: 0,
      });
      // Each event it wrote is a change row (#3283); the Seasons' details keep only what was left alone.
      const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { seasons: Array<{ sportLeagueSeasonId: string; season: string; skipped: unknown[] }>; writeDiagnostics: { rows: Array<{ disposition: string; entityType: string; name?: string; before?: unknown; after?: unknown }> } };
      expect(details.seasons.map((season) => [season.sportLeagueSeasonId, season.season, season.skipped.length])).toEqual([[own.current.id, '2026', 1], [own.next.id, '2027', 1]]);
      expect(details.writeDiagnostics.rows.map(({ disposition, entityType, name }) => [disposition, entityType, name])).toEqual([
        [SyncWriteDisposition.CREATED, SyncWriteSubject.SPORT_EVENT, `Open ${own.current.id}`],
        [SyncWriteDisposition.UPDATED, SyncWriteSubject.SPORT_EVENT, 'Moved Open'],
        [SyncWriteDisposition.CREATED, SyncWriteSubject.SPORT_EVENT, `Open ${own.next.id}`],
      ]);
      expect(details.writeDiagnostics.rows[1]).toMatchObject({ internalId: movedId, externalId: 'moved', before: { startDate: 'then' }, after: { startDate: 'now' } });
      expect(job).toMatchObject({
        status: BackgroundJobStatus.SUCCEEDED,
        changedCount: 3,
        result: { syncRunId: run.id, sportLeagueSeasonIds: [own.current.id, own.next.id], skipped: 2, alreadyStarted: 0, written: { total: 3, unchanged: 0, created: 2, updated: 1, deleted: 0 } },
      });
    });

    it('counts the provider events it skipped because they had already started, on the run and in its result', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const importProviderSeason = jest.fn(async (): Promise<ProviderSeasonImport> => ({
        created: [],
        skipped: [
          { externalId: 'w1', name: 'Week 1', reason: 'ALREADY_STARTED' },
          { externalId: 'w2', name: 'Week 2', reason: 'ALREADY_LINKED' },
        ],
        unmatched: [],
        placed: [],
        unplaced: [],
        conflicted: [],
        slotsNeedingDates: null,
        slotsWithoutConferenceTeams: null,
        unplacedNames: [],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const { sync, syncRuns } = build({ leagues: [pga], seasons, importProviderSeason });

      const result = await endOfAnswer(await sync.run({ of: SyncLeagueEventsOf.SEASON, sportLeagueId: pga.id, sportLeagueSeasonId: own.current.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE }));

      expect(result).toMatchObject({ changedCount: 0, result: { skipped: 2, alreadyStarted: 1 } });
      expect(syncRuns.rows[0]?.stats).toMatchObject({ skipped: 2, alreadyStarted: 1 });
    });

    it('shows its progress on the run after each Season while it runs', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { runner, syncRuns, queueScheduled } = build({ leagues: [pga], seasons });

      await queueScheduled();
      await runner.drain();

      const inProgress = syncRuns.move.mock.calls.filter(([, update]) => update.move.to === ProviderSyncRunStatus.IN_PROGRESS);
      expect(inProgress.map(([, update]) => [update.stats['seasonsDone'], update.stats['seasonCount'], update.changedCount])).toEqual([[1, 2, null], [2, 2, null]]);
    });

    it('fails the job at once, with no retry and not one Season done, when the provider\'s plan refuses the league, and marks its run FAILED with the code', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>()
        .mockRejectedValue(new CodedError('PROVIDER_LEAGUE_REFUSED', 'Your plan does not include the PGA TOUR.'));
      const { runner, jobs, syncRuns, logger, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

      await queueScheduled();
      await runner.drain();

      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, itemErrorCount: 2, errorType: JobErrorType.NO_ITEM_DONE, lastError: expect.stringContaining('Your plan does not include the PGA TOUR.') });
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.FAILED });
      expect(syncRuns.move.mock.calls.at(-1)?.[1].details).toMatchObject({
        failurePayload: { error: { code: 'PROVIDER_LEAGUE_REFUSED', message: 'Your plan does not include the PGA TOUR.' } },
      });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.leagueSync.failed' }), expect.any(String));
    });

    it('raises one PROVIDER_LEAGUE_UNKNOWN ERROR finding and fails the job at once, with no retry, when the provider does not read the league the mapping names', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>()
        .mockRejectedValue(new CodedError('PROVIDER_LEAGUE_UNKNOWN', 'BALLDONTLIE reads no enabled league with the code "xfl" for this sport.'));
      const { runner, jobs, syncRuns, findings, sourceResolves, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

      await queueScheduled();
      await runner.drain();

      expect(findings.raiseOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, [{
        kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN,
        severity: ProviderSyncFindingSeverity.ERROR,
        sportLeagueId: pga.id,
        sportEventId: null,
        providerValue: 'pga',
        providerValueName: 'PGA TOUR',
      }]);
      // Only the check of the league's own Seasons, which a failed read does not touch, resolves anything.
      expect(sourceResolves().map(([, , subject]) => subject.kind)).toEqual([ProviderSyncFindingKind.SEASON_MISSING]);
      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, itemErrorCount: 2, lastError: expect.stringContaining('reads no enabled league with the code') });
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.FAILED });
    });

    it('resolves the league\'s open PROVIDER_LEAGUE_UNKNOWN finding once a later events sync of it completes', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { runner, syncRuns, findings, queueScheduled } = build({ leagues: [pga], seasons });

      await queueScheduled();
      await runner.drain();

      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED });
      expect(findings.resolveOfLeagueOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, sportLeagueId: pga.id });
    });

    it('raises no PROVIDER_LEAGUE_UNKNOWN finding when the provider refuses the league it does read', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>()
        .mockRejectedValue(new CodedError('PROVIDER_LEAGUE_REFUSED', 'Your plan does not include the PGA TOUR.'));
      const { runner, findings, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

      await queueScheduled();
      await runner.drain();

      expect(findings.raiseOfProvider).not.toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN })]);
    });

    it('completes the job and its run with item errors when the provider is unreachable for one Season, queues no retry, and keeps the Seasons it finished on the run', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>(async (sportLeagueId, providerSeasonId) => {
        if (providerSeasonId === '2027') throw new Error('vendor unavailable');
        return allReadSlate([providerEvent(`${sportLeagueId}-${providerSeasonId}`)]);
      });
      const { runner, jobs, syncRuns, findings, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

      await queueScheduled();
      await runner.drain();

      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 1, changedCount: 1 });
      expect(jobs.rows[0]?.lastError).toBeUndefined();
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorMessage: null, stats: { skipped: 1, alreadyStarted: 0, writeRows: 1, writeCreated: 1 }, changedCount: 1, errorCount: 1 });
      // The run's outcome is checked as what it is, with how many items failed.
      expect(findings.checkRunOutcome).toHaveBeenCalledTimes(1);
      expect(findings.checkRunOutcome).toHaveBeenCalledWith(expect.objectContaining({ id: syncRuns.rows[0]?.id }), ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 1);
    });

    describe('a Season\'s lists with a row that could not be read (#4602)', () => {
      const unreadRow = (entityType: FailedSyncRow['entityType'], externalId: string): FailedSyncRow => ({ entityType, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: 'the row has no status', providerCode: ProviderCode.BALLDONTLIE, externalId });
      const unreadSlateGame = (externalId: string, place: ProviderPlace | null) => ({ failedRow: unreadGameOf(externalId).failedRow, place });
      /** An import that leaves a slot without dates and a conference without teams, and names nothing else. */
      const wantingImport = () => mockFn<SportEventService['importProviderSeason']>(async () => ({
        created: [], skipped: [], unmatched: [], placed: [], unplaced: [], conflicted: [], unplacedNames: [],
        slotsNeedingDates: [{ seasonSlotId: 'undated', failing: true }, { seasonSlotId: 'dated', failing: false }],
        slotsWithoutConferenceTeams: [{ seasonSlotId: 'no-teams', failing: true }],
        eventNames: new Map(), slateEvents: new Map(), changedAfterCompleted: [], unscoredFormats: [], unnamedSlots: [], roundCountMismatches: [], finishedSlotsListed: [], slotStartFills: NO_START_FILLS,
      }));
      const raisedKinds = (findings: ReturnType<typeof build>['findings']) => findings.raiseOfProvider.mock.calls.flatMap(([, found]) => found).map(({ kind }) => kind);

      it('writes the events that read, names each unread game\'s place to the import, keeps each failed row on the run, and ends the run and its job completed with item errors', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const pga = syncedLeague(seasons);
        const games = [unreadSlateGame('900', reg(3)), unreadSlateGame('901', null)];
        const event = unreadRow(SyncWriteSubject.SPORT_EVENT, 'open');
        const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, season: string) => (season === '2026'
          ? { rows: [providerEvent('masters')], failedRows: [event], unreadGames: games }
          : allReadSlate([providerEvent('next')])));
        const { runner, jobs, syncRuns, sportEvents, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

        await queueScheduled();
        await runner.drain();

        expect(importInputs(sportEvents).map(({ providerEvents, unreadPlaces }) => [providerEvents.map(({ externalId }) => externalId), unreadPlaces])).toEqual([[['masters'], [reg(3), null]], [['next'], []]]);
        expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 3 });
        expect(syncRuns.move.mock.calls.at(-1)?.[1].details).toMatchObject({ writeDiagnostics: { rows: expect.arrayContaining([event, ...games.map(({ failedRow }) => failedRow)]) } });
        expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS });
      });

      it('raises nothing for what a slate missing a row does not list, and resolves no finding by its absence, while a slot that passes its check still resolves', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const pga = syncedLeague(seasons);
        const covered = [{ sportEventId: randomUUID(), externalId: 'zurich', name: 'Zurich Classic', started: false }];
        const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, _season: string) => ({ rows: [providerEvent('masters')], failedRows: [], unreadGames: [unreadSlateGame('900', null)] }));
        const { sync, findings } = build({ leagues: [pga], seasons, listSeasonEvents, coveredUnlisted: covered, importProviderSeason: wantingImport() });

        await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

        expect(raisedKinds(findings)).toEqual([]);
        expect(findings.resolveSeasonEventsOfProviderExceptValues).not.toHaveBeenCalled();
        expect(findings.resolveSeasonValueOfProviderExceptSlots).not.toHaveBeenCalled();
        expect(findings.resolveOfLeagueOfProviderNotSeenSince).not.toHaveBeenCalled();
        expect(findings.resolveValuesOfProvider).not.toHaveBeenCalledWith(PROVIDER_ROW, expect.objectContaining({ kind: ProviderSyncFindingKind.GAMES_UNPLACED }));
        expect(findings.resolveSlotsOfProvider).toHaveBeenCalledWith(PROVIDER_ROW, { kind: ProviderSyncFindingKind.SLOT_DATES_NEEDED, sportLeagueId: pga.id, seasonSlotIds: ['dated'] });
      });

      it('still raises and resolves from a slate read whole when only a team of the league\'s list could not be read, but not that a conference has no teams, nor that the Season\'s teams are unsourced', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const nba = syncedLeague(seasons, { name: 'NBA' });
        const covered = [{ sportEventId: randomUUID(), externalId: 'finals', name: 'Finals', started: false }];
        const lakers: ProviderParticipant = { providerCode: ProviderCode.BALLDONTLIE, externalId: '14', sport: Sport.BASKETBALL, name: 'Lakers', status: SportEventParticipantStatus.ACTIVE };
        const team = unreadRow(SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, '20');
        const { runner, syncRuns, findings, queueScheduled } = build({ leagues: [nba], seasons, teams: [lakers], unreadTeams: [team], coveredUnlisted: covered, importProviderSeason: wantingImport() });

        await queueScheduled();
        await runner.drain();

        // Only the current Season reads the league's teams: the next one's conference check stands.
        expect(raisedKinds(findings).sort()).toEqual([
          ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING,
          ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, ProviderSyncFindingKind.COVERED_EVENT_UNLISTED,
          ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingKind.SLOT_DATES_NEEDED,
        ]);
        expect(findings.resolveOfLeagueOfProviderNotSeenSince).toHaveBeenCalled();
        expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 });
        expect(syncRuns.move.mock.calls.at(-1)?.[1].details).toMatchObject({ writeDiagnostics: { rows: expect.arrayContaining([team]) } });
      });

      it.each(['a team', 'a regular-season game'] as const)('gives a started Season no first team rows from a run %s of which could not be read, and every team its row from the next run, which reads the regular season again', async (unread) => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const nba = syncedLeague(seasons, { name: 'NBA' });
        const team = (externalId: string): ProviderParticipant => ({ providerCode: ProviderCode.BALLDONTLIE, externalId, sport: Sport.BASKETBALL, name: `Team ${externalId}`, status: SportEventParticipantStatus.ACTIVE });
        const game = (providerGameId: string, teams: [string, string]): ProviderRegularSeasonGame => ({ providerGameId, startsAt: new Date('2026-11-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams });
        const games = [game('501', ['14', '2']), game('502', ['14', '20'])];
        const { sync, seasonSchedule, seasonTeams } = build({ leagues: [nba], seasons, teams: [team('14'), team('2'), team('20')], regularSeasonGames: games });
        // The Season has rows once a write gives a listed team one, as its table would.
        const rowsAfterRun: string[][] = [];
        const rowsOf = new Set<string>();
        seasonTeams.hasSeasonTeams.mockImplementation(async () => rowsOf.size > 0);
        seasonTeams.persistSeasonTeams.mockImplementation(async (teams, { playing }) => {
          for (const { externalId } of teams) if (playing.has(externalId)) rowsOf.add(externalId);
          return emptySyncWriteDiagnostics();
        });
        if (unread === 'a team') seasonSchedule.listLeagueTeams.mockResolvedValueOnce({ rows: [team('14'), team('2')], failedRows: [unreadRow(SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, '20')] });
        else seasonSchedule.listRegularSeasonGames.mockResolvedValueOnce({ rows: [games[0]], failedRows: [unreadGameOf('502').failedRow] });

        for (const attempt of [1, 2]) {
          await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: nba.id }, { jobId: randomUUID(), attempt, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });
          rowsAfterRun.push([...rowsOf].sort());
        }

        expect(rowsAfterRun).toEqual([[], ['14', '2', '20']]);
      });

      it('makes no event of a rating week, and does not cancel it, while one of its games could not be read, whichever Season it is of', async () => {
        const own = seasonsOf();
        const week = { weekNumber: 3, startsAt: new Date('2026-11-02T05:00:00Z'), endsAt: new Date('2026-11-09T05:00:00Z') };
        const game: ProviderRegularSeasonGame = { providerGameId: '501', startsAt: new Date('2026-11-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['10', '20'] };
        for (const [season, games] of [[own.current, [game]], [own.last, [game]], [own.last, []]] as const) {
          const seasons = new Map<string, SyncableSportLeagueSeason[]>();
          const nba = syncedLeague(seasons, { name: 'NBA' }, own);
          const { runner, syncRuns, sportEvents, slotStatuses, queueScheduled } = build({
            leagues: [nba], seasons, regularSeasonGames: [...games], unreadRegularSeasonGames: [unreadGameOf('502').failedRow],
            ratingWeeks: [{ seasonSlotId: 'week-3', sportLeagueSeasonId: season.id, week, event: null }],
          });

          await queueScheduled();
          await runner.drain();

          const gamesOf = importInputs(sportEvents).filter((input) => input.sportLeagueSeasonId === season.id).flatMap(({ providerEvents }) => providerEvents.flatMap(({ providerSlots }) => providerSlots.flatMap(({ gameIds }) => gameIds ?? [])));
          expect(gamesOf).toEqual([]);
          expect(slotStatuses.cancelUnplayedWeek).not.toHaveBeenCalled();
          expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 });
        }
      });

      it('counts a game two reads could not read once, beside a Season the provider did not answer for, and keeps the first-game read\'s failed rows', async () => {
        const seasons = new Map<string, SyncableSportLeagueSeason[]>();
        const pga = syncedLeague(seasons);
        const game = unreadSlateGame('900', null);
        const listSeasonEvents: ListSeasonEvents = jest.fn(async (_league: string, season: string) => {
          if (season === '2027') throw new Error('vendor unavailable');
          return { rows: [providerEvent('masters')], failedRows: [], unreadGames: [game] };
        });
        const competition = { sportLeagueSeasonCompetitionId: 'regular', sportLeagueSeasonId: 'season', providerSeasonId: '2026', seasonStartsAt: NOW, weekOneSeasonSlotId: 'week-1' };
        const firstGamesRead = async (): Promise<FirstGameRead[]> => [{ competition, found: 'WAITING', failedRows: [game.failedRow, unreadGameOf('901').failedRow] }];
        const { runner, syncRuns, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents, firstGamesRead });

        await queueScheduled();
        await runner.drain();

        // Two games and one Season.
        expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 3 });
      });
    });

    it('marks the run an earlier try left IN_PROGRESS as interrupted, then records its own', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { sync, syncRuns, findings } = build({ leagues: [pga], seasons });
      const jobId = randomUUID();
      const stale = await syncRuns.create({
        providerCode: ProviderCode.BALLDONTLIE, kind: ProviderSyncKind.EVENTS, trigger: JobTrigger.SCHEDULE,
        sportLeagueId: pga.id, sportEventId: null, backgroundJobId: jobId, status: ProviderSyncRunStatus.IN_PROGRESS,
        startedAt: NOW, completedAt: null, ...syncRunOutcome(),
      });

      await sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: pga.id }, { jobId, attempt: 2, renewLease: stillHeld, trigger: JobTrigger.SCHEDULE });

      expect(syncRuns.rows.map((run) => [run.id === stale.id, run.status])).toEqual([[true, ProviderSyncRunStatus.FAILED], [false, ProviderSyncRunStatus.COMPLETED]]);
      expect(syncRuns.rows[0]).toMatchObject({ outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED, errorMessage: expect.stringContaining('Interrupted'), errorCount: 1 });
      // The interrupted run opens the league's SYNC_FAILED finding; the completed one then resolves it (#2092).
      expect(findings.checkRunOutcome.mock.calls.map(([run, outcome]) => [run.id === stale.id, outcome])).toEqual([
        [true, ProviderSyncRunStatus.FAILED],
        [false, ProviderSyncRunStatus.COMPLETED],
      ]);
    });

    // The lease between Seasons is the runner's, renewed between parts (#3005): proved in
    // background-job-runner.test.ts for every job in parts.
    it('still syncs the next Season when one Season\'s read fails, then ends the run and the job completed with item errors, naming the failed Season once though two of its parts failed', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const own = seasonsOf();
      const pga = syncedLeague(seasons, {}, own);
      const listSeasonEvents = jest.fn<ReturnType<ListSeasonEvents>, Parameters<ListSeasonEvents>>(async (sportLeagueId, providerSeasonId) => {
        if (providerSeasonId === '2026') throw new Error('vendor unavailable');
        return allReadSlate([providerEvent(`${sportLeagueId}-${providerSeasonId}`)]);
      });
      const { runner, jobs, syncRuns, sportEvents, queueScheduled } = build({ leagues: [pga], seasons, listSeasonEvents });

      await queueScheduled();
      await runner.drain();

      // The current Season's read failed first; the next Season was still read and imported.
      expect(importInputs(sportEvents).map((input) => input.sportLeagueSeasonId)).toEqual([own.next.id]);
      const failedSeason = { name: 'season', subjectId: own.current.id, errorType: JobErrorType.OTHER, error: 'vendor unavailable' };
      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 1 });
      expect(keptItemErrorsIn(jobs.rows[0]?.result)).toEqual({ count: 1, items: [failedSeason] });
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorMessage: null, errorCount: 1 });
      // The closing write names the failed Season, and keeps what the Season that ran wrote.
      const details = syncRuns.move.mock.calls.at(-1)?.[1].details;
      expect(details).toMatchObject({ itemErrors: { count: 1, items: [failedSeason] }, seasons: [expect.objectContaining({ sportLeagueSeasonId: own.next.id })] });
      expect(details).not.toHaveProperty('failedParts');
    });

    it('answers a failed part that is no Season as an item of its own, by the part\'s name, with every Season done', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const pga = syncedLeague(seasons);
      const { runner, jobs, syncRuns, queueScheduled } = build({ leagues: [pga], seasons, firstGamesRead: () => Promise.reject(new Error('first games unavailable')) });

      await queueScheduled();
      await runner.drain();

      expect(jobs.rows[0]).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
      expect(keptItemErrorsIn(jobs.rows[0]?.result)).toEqual({ count: 1, items: [{ name: 'first-games', errorType: JobErrorType.OTHER, error: 'first games unavailable' }] });
      expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 });
    });

    it('fails at once, recording no run, for a league gone or no longer synced', async () => {
      const seasons = new Map<string, SyncableSportLeagueSeason[]>();
      const unsynced = syncedLeague(seasons, { syncProviders: []});
      const { sync, syncRuns } = build({ leagues: [unsynced], seasons });

      await expect(sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: randomUUID() }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.ADMIN }))
        .rejects.toMatchObject({ name: 'PermanentBackgroundJobError' });
      await expect(sync.run({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: unsynced.id }, { jobId: randomUUID(), attempt: 1, renewLease: stillHeld, trigger: JobTrigger.ADMIN }))
        .rejects.toMatchObject({ name: 'PermanentBackgroundJobError' });
      expect(syncRuns.rows).toHaveLength(0);
    });
  });
});

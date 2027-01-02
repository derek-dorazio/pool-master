import { allReadSlate } from '../../support/feed-rows';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { zEventBracketTeamListResponse, zEventFieldTeamListResponse } from '@poolmaster/contract/sdk/schemas';
import { SlotTiebreakerService } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { createSlotTiebreakerReader } from '../../../packages/core-api/src/modules/events/wiring';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { deleteTestSportLeagues, testSlotDefinitionId, testSlotId } from '../../support/test-slots';
import { syncSlotsFor } from '../../support/sync-slots';
import { vendor } from '../../support/provider-places';
import { testDomainEvents } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  UserResetPasswordResponseSchema,
  ContestConfigTemplateResponseSchema,
  ContestConfigTemplateListResponseSchema,
  IngestionScheduleSchema,
  CustomerLeagueListResponseSchema,
  LeagueResponseSchema,
  ProviderLeagueResponseSchema,
  ProviderListResponseSchema,
  ProviderSettingsResponseSchema,
  ProviderManualSyncSubmissionResponseSchema,
  ProviderSyncRunDetailDtoSchema,
  SuccessResponseSchema,
  UserResponseSchema,
  SportLeagueParticipantListResponseSchema,
  SportEventParticipantListResponseSchema,
  SportEventResponseSchema,
  SportLeagueSeasonSlotDtoSchema,
  SportLeagueSeasonListResponseSchema,
  ActivityJobResponseSchema,
  ActivityJobItemListResponseSchema,
  ActivityListResponseSchema,
  SportEventRoundListResponseSchema,
  SportEventTierListResponseSchema,
  SportLeagueListResponseSchema,
  SportLeagueSettingsResponseSchema,
  SportLeagueOverviewListResponseSchema,
  SportLeagueSyncListResponseSchema,
  SportLeagueEventOverviewListResponseSchema,
  SportEventsAtProviderIdResponseSchema,
  SportLeagueParticipantOverviewListResponseSchema,
  SportLeagueStructureResponseSchema,
  SportListResponseSchema,
} from '@poolmaster/shared/dto';
import type {
  FieldRowAdminActionsResponse,
  SetFieldRowStatusResponse,
  ContestConfigTemplateListResponse,
  ContestConfigTemplateResponse,
  ErrorEnvelope,
  IngestionSchedule,
  LeagueResponse,
  SportLeagueParticipantListResponse,
  ProviderListResponse,
  ProviderManualSyncSubmissionResponse,
  ProviderSyncRunDetailDto,
  ReleaseEventResponse,
  SportEventResponse,
  SportLeagueSeasonSlotResponse,
  SportEventRoundListResponse,
  SportLeagueEventOverviewListResponse,
  SportLeagueListResponse,
  SuccessResponse,
  UserResetPasswordResponse,
  UserResponse,
} from '@poolmaster/shared/dto';
import { zActivityJobDetailResponse, zActivityJobRetryResponse, zErrorEnvelope, zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import type { AddedSportLeagueSeasonProviderIdResponse, CreatedSportLeagueSeasonResponse, NextSportLeagueSeasonProposalResponse, SportLeagueSeasonListResponse } from '@poolmaster/shared/dto';
import { ingestionModule } from '../../../packages/core-api/src/modules/ingestion/routes';
import { participantsModule } from '../../../packages/core-api/src/modules/participants/routes';
import { eventsModule } from '../../../packages/core-api/src/modules/events/routes';
import { IngestionService } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { requestLimitPlugin } from '../../../packages/core-api/src/plugins/request-limit';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { unitOfWorkRoutes } from '../../../packages/core-api/src/plugins/unit-of-work';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import { ProviderRemapService } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';
import { activityModule } from '../../../packages/core-api/src/modules/activity/routes';
import { ActivityService } from '../../../packages/core-api/src/modules/activity/activity-service';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { ProviderPayloadRecorder } from '../../../packages/core-api/src/modules/ingestion/adapters/provider-payload-recorder';
import { holdingBackgroundJobs,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationEventSyncJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders, integrationSportEventServices, integrationProviderSettings, integrationSyncFindings, integrationSeasonTeams, integrationAdminSlotStatuses, integrationSlotResettles, integrationEventsModuleServices, integrationParticipantService,
  integrationAdapters, integrationJobUnitOfWork,
  integrationEventResults,
  integrationOwners, integrationIdentityMappings,
  integrationSeasonSchedule,
} from '../helpers';
import type {
  ProviderPayloadCaptureSession,
  ProviderPayloadDiagnostics,
  ProviderSeasonEvents,
  SportDataProvider,
  SportEvent,
  SportEventDetail,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { fixtureTourId, freshEventEdition, mapEventToProvider, withCurrentSeason } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_CODE, syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { NewestProviderDocumentReader } from '../../../packages/core-api/src/modules/ingestion/newest-provider-document';
import { ProviderDocumentScopes } from '../../../packages/core-api/src/modules/ingestion/provider-document-scope';
import { SampleProviderDocumentReader } from '../../../packages/core-api/src/modules/ingestion/sample-provider-document';
import { JobStartedAs, LeagueStatus, EventGrouping, ProviderCode, Sport, SportEventParticipantStatus, SportEventStatus, ProviderEventIdKind, StartPrecision } from '@poolmaster/shared/domain';
import { sportPlay } from '../../support/sport-play';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { buildTestFastify } from '../../support/test-fastify';
import { createEventOnSlots, createSlottedEvent, type EventSlotDates } from '../../support/slotted-events';
import { createFieldRows } from '../../support/field-row-seeds';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { requestJobStart } from '../../../packages/core-api/src/plugins/request-job-start';
import { testJobStarts } from '../../support/in-memory-background-jobs';
import { NO_WEEK_POLLS } from '../../support/week-polls';
import { ROUTE_UNIT_OF_WORK, TEST_JWT_CREDENTIAL, TEST_TUNING } from '../../support/system-config';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';

function emptyLiveScorePersistenceResult() {
  return {
    usedRows: 0,
    updatesReturned: 0,
    updatesPersisted: 0,
    changed: [],
    updatesSkipped: 0,
    writeDiagnostics: {
      summary: {
        total: 0,
        unchanged: 0,
        created: 0,
        updated: 0,
        deleted: 0,
      },
      rows: [],
    },
  };
}

class OperationalContractProvider implements SportDataProvider {
  providerCode: ProviderCode = ProviderCode.BALLDONTLIE;
  providerName = 'Contract Provider';

  hasReaderFor(): boolean {
    return true;
  }

  async getUpcomingEvents(): Promise<ProviderSeasonEvents> {
    return allReadSlate([
      {
        externalId: 'event-1',
        idKind: ProviderEventIdKind.EVENT,
        providerCode: this.providerCode,
        sport: 'GOLF',
        name: 'Contract Masters',
        venue: 'Contract National',
        location: 'Augusta, GA',
        startDate: new Date('2026-04-10T15:00:00.000Z'),
        end: { at: new Date('2026-04-14T21:00:00.000Z'), precision: StartPrecision.DATE_TIME },
        rounds: 4,
        providerSlots: [],
      },
    ]);
  }

  async getEventDetails(eventId: string): Promise<SportEventDetail | null> {
    if (eventId !== 'event-1') {
      return null;
    }

    return {
      failedRows: [], unreadGames: [],
      externalId: 'event-1',
      idKind: ProviderEventIdKind.EVENT,
      providerCode: this.providerCode,
      sport: 'GOLF',
      name: 'Contract Masters',
      venue: 'Contract National',
      location: 'Augusta, GA',
      startDate: new Date('2026-04-10T15:00:00.000Z'),
      end: { at: new Date('2026-04-14T21:00:00.000Z'), precision: StartPrecision.DATE_TIME },
      rounds: 4,
      providerSlots: [],
      participants: [
        {
          externalId: 'golfer-1',
          providerCode: this.providerCode,
          sport: 'GOLF',
          name: 'Avery Hart',
          firstName: 'Avery',
          lastName: 'Hart',
          nationality: 'US',
          status: SportEventParticipantStatus.ACTIVE,
        },
        {
          externalId: 'golfer-2',
          providerCode: this.providerCode,
          sport: 'GOLF',
          name: 'Brooke Vale',
          firstName: 'Brooke',
          lastName: 'Vale',
          nationality: 'US',
          status: SportEventParticipantStatus.ACTIVE,
        },
      ],
    };
  }

  async getLiveScores(): Promise<ProviderLiveScores> {
    return { category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: 'unused', rounds: [] };
  }
}

class EmptyDiagnosticsProvider extends OperationalContractProvider implements ProviderPayloadDiagnostics {
  override providerCode = ProviderCode.BALLDONTLIE;
  override providerName = 'Empty Diagnostics Provider';
  private readonly payloads = new ProviderPayloadRecorder('test.scores', () => new Date('2026-04-05T12:00:00.000Z'));

  beginProviderPayloadCapture(): ProviderPayloadCaptureSession {
    return this.payloads.beginProviderPayloadCapture();
  }

  override async getLiveScores(): Promise<ProviderLiveScores> {
    this.payloads.record('/test/scores', 18, { contestants: [] });
    return { category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: 'empty-diagnostics-event', rounds: [] };
  }
}

/**
 * An app carrying the ingestion module (and the participants module, whose provider-mapping
 * bind names a registered provider) over a registry holding one contract provider, so the
 * operations run against a provider the test controls. The auth guard is registered as the
 * application registers it: the sync handlers read the signed-in root admin from it.
 */
/** A contract provider whose slate carries a tour name, as the mock's tour seeds do (#385). */
/**
 * A provider whose slate is one PGA TOUR year, under BALLDONTLIE's id so a league synced from its
 * seeded PGA TOUR row reads it (#1997); the third event is another league's.
 */
class TourSlateContractProvider extends OperationalContractProvider {
  constructor(private readonly tour: string) {
    super();
    this.providerCode = SYNCED_PROVIDER_CODE;
  }

  override async getUpcomingEvents(): Promise<ProviderSeasonEvents> {
    const event = (externalId: string, name: string, providerLeagueCode: string, day: string): SportEvent => {
      const startDate = new Date(`${day}T12:00:00.000Z`);
      const endDate = new Date(`${day.slice(0, 8)}${String(Number(day.slice(8)) + 3).padStart(2, '0')}T23:00:00.000Z`);
      // A tournament's code is its own id, which the test league's slots map (#2005).
      return { externalId, idKind: ProviderEventIdKind.EVENT, providerCode: this.providerCode, sport: 'GOLF', name, startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds: 4, providerSlots: [{ place: vendor(externalId), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }], providerLeagueCode };
    };
    return allReadSlate([
      event(`${this.tour}-alpha`, `${this.tour} Alpha Open`, 'pga', '2085-03-05'),
      event(`${this.tour}-bravo`, `${this.tour} Bravo Classic`, 'pga', '2085-04-09'),
      event(`${this.tour}-other`, `${this.tour} Other Tour Event`, 'lpga', '2085-05-07'),
    ]);
  }
}

/**
 * A golf event on a tour of its own synced from BALLDONTLIE's PGA TOUR, kept under `externalId`,
 * BALLDONTLIE's id for it, as the tour's sync leaves it (#2004): what an event sync names by its
 * own id.
 */
/** An event its league's provider syncs, in play by default so it can run both sync kinds (#2238). */
async function syncedEvent(
  externalId: string,
  status: SportEventStatus = SportEventStatus.IN_PROGRESS,
  slot: EventSlotDates = { startsAt: new Date('2026-04-10T15:00:00.000Z') },
) {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
  const tour = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Contract Sync Tour ${randomUUID()}` } });
  await syncLeagueTo(prisma, tour.id, 'pga');
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sportLeagueId: tour.id })), name: `Contract Sync ${externalId}`, status, slots: [slot] });
  await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId });
  return event;
}

async function buildIngestionApp(provider: SportDataProvider | null): Promise<FastifyInstance> {
  const app = buildTestFastify();
  // Each write route runs in one unit of work, as the app's own set-up gives it (#3005).
  await app.register(unitOfWorkRoutes, { unitOfWork: new PrismaUnitOfWork(getAppPrisma(), ROUTE_UNIT_OF_WORK), actors: integrationAdapters().users });
  const registry = new ProviderRegistry();
  if (provider) registry.register(provider);
  const eventSyncJobs = integrationEventSyncJobs(registry, {
    onEventDetail: async () => ({ usedRows: 0, writeDiagnostics: emptySyncWriteDiagnostics() }),
    onLiveScores: async () => emptyLiveScorePersistenceResult(),
  });
  const backgroundJobs = integrationBackgroundJobs();
  const providerRows = integrationProviderSettings(getAppPrisma(), registry);
  // One ledger marks the run and records its outcome, as the app wires it.
  const runLedger = new ProviderSyncRunLedger(integrationOwners().ingestion.providerSyncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, integrationSyncFindings(getAppPrisma(), providerRows.rows));
  const ingestionService = new IngestionService({
    years: integrationAdapters().championshipYears,
    now: () => new Date(),
    registry,
    sportEvents: integrationOwners().events.sportEvents,
    syncRuns: integrationOwners().ingestion.providerSyncRuns,
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    providerSettings: providerRows.rows,
    webhooks: providerRows.webhooks,
    jobHistory: integrationOwners().jobQueue.backgroundJobs,
    syncNowJobs: backgroundJobs.queue.as(JobStartedAs.OWN_REQUEST),
    syncRunLedger: runLedger,
  });
  const leagueEventsSync = new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: integrationAdapters().championshipYears,
    now: () => new Date(),
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    seasonSchedule: integrationSeasonSchedule(getAppPrisma(), registry),
    firstGames: { read: async () => [], write: async () => [] },
    // No feed here states whether a Season's schedule is whole (#2644).
    seasonScheduleStates: { fromFeed: async () => null },
    ratingWindow: { windowSlotsNeeded: async () => [] },
    slotStatuses: { cancelUnplayedWeek: async () => false },
    seasonTeams: integrationSeasonTeams(getAppPrisma(), integrationSyncFindings(getAppPrisma(), providerRows.rows)),
    seasonRows: integrationAdapters(getAppPrisma()).sportLeagueSeasons,
    runMarks: new FetchingJobRunMarks(runLedger, integrationJobUnitOfWork(getAppPrisma())),
    sportEvents: integrationSportEventServices(getAppPrisma(), providerRows.providers).sportEvents,
    runLedger,
    weekPolls: NO_WEEK_POLLS,
    jobs: backgroundJobs.queue,
    syncNowJobs: backgroundJobs.queue.as(JobStartedAs.OWN_REQUEST),
    seasons: integrationAdapters(getAppPrisma()).sportLeagueSeasons,
    findings: integrationSyncFindings(getAppPrisma(), providerRows.rows),
  });
  backgroundJobs.runWith({
    SYNC_EVENT_FIELD: { fetch: (payload, context) => eventSyncJobs.fetchField(payload, context) },
    SYNC_EVENT_SCORES: { fetch: (payload, context) => eventSyncJobs.fetchScores(payload, context) },
    SYNC_LEAGUE_EVENTS: { parts: (payload, context) => leagueEventsSync.parts(payload, context) },
  });

  // As the app registers it: a job a root admin route queues records ADMIN and the admin (#3152).
  await app.register(requestJobStart, { starts: testJobStarts });
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(requestLimitPlugin, { requestLimits: TEST_TUNING.requestLimits });
  const activity = new ActivityService({ now: () => new Date(),
    finishedJobsKeptDays: TEST_TUNING.kept.operatorRowsDays,
    jobs: integrationOwners().jobQueue.backgroundJobs,
    backgroundJobTypeDefinitions,
    syncRuns: integrationOwners().ingestion.providerSyncRuns,
    sportEvents: integrationOwners().events.sportEvents,
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagues,
  });
  const providerDocumentScopes = new ProviderDocumentScopes({
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    seasons: integrationAdapters(getAppPrisma()).sportLeagueSeasons,
    sportEvents: integrationOwners().events.sportEvents,
    documents: integrationOwners().ingestion.providerDocuments,
  });
  await app.register(ingestionModule, {
    prefix: '/api/v1/ingestion',
    documentBodyLimitBytes: TEST_TUNING.bodyBytes.document,
    ingestionService,
    providerRegistry: registry,
    providerDocuments: providerRows.documentService,
    newestProviderDocuments: new NewestProviderDocumentReader({ scopes: providerDocumentScopes, documents: integrationOwners().ingestion.providerDocuments }),
    sampleProviderDocuments: new SampleProviderDocumentReader({ scopes: providerDocumentScopes }),
    leagueEventsSync,
    jobs: backgroundJobs.queue,
    providerRemap: new ProviderRemapService({
      now: () => new Date(),
      remap: integrationAdapters().providerRemap,
      sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
      schedule: integrationSeasonSchedule(getAppPrisma(), registry),
      findings: integrationSyncFindings(getAppPrisma(), providerRows.rows),
      identity: integrationIdentityMappings(integrationSyncFindings(getAppPrisma(), providerRows.rows)),
      // A re-map targets a provider league whose reader runs, as the switch does (#3288): no adapter is built here, so every one reads.
      providerLeagues: integrationSportEventServices(getAppPrisma(), { ...providerRows.providers, hasReaderFor: () => true }).sportLeagues,
      participants: integrationOwners().participants.participants,
      eventRows: integrationAdapters(getAppPrisma()).sportEvents,
      ownRequestJobs: backgroundJobs.queue.as(JobStartedAs.OWN_REQUEST),
    }),
    activity,
    providerSettings: providerRows.settingsService,
  });
  await app.register(activityModule, { prefix: '/api/v1/activity', activity, jobs: backgroundJobs.queue });
  await app.register(participantsModule, { prefix: '/api/v1/participants', participantService: integrationParticipantService(getAppPrisma(), testDomainEvents({ queue: backgroundJobs.queue })) });
  await app.register(eventsModule, {
    prefix: '/api/v1/events',
    ingestionService,
    ...integrationEventsModuleServices(getAppPrisma(), { providerRegistry: registry, webhooks: providerRows.webhooks, domainEvents: testDomainEvents() }),
    slotTiebreakers: new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(), now: () => new Date(), slots: createSlotTiebreakerReader(integrationAdapters()), games: integrationOwners().events.slotTiebreakers, eventRows: integrationAdapters(getAppPrisma()).sportEvents, findings: integrationSyncFindings(getAppPrisma()), domainEvents: testDomainEvents() }),
    slotStatuses: integrationAdminSlotStatuses(getAppPrisma()),
    slotResettles: integrationSlotResettles(getAppPrisma()),
    jobs: backgroundJobs.queue,
  });
  await app.ready();

  return app;
}

/** How long a test waits for a manual sync run to finish. */
const PROVIDER_SYNC_RUN_DEADLINE_MS = 10_000;

async function waitForProviderSyncRun(
  syncRunId: string,
): Promise<{ status: string; outcomeCode: string | null; errorMessage: string | null; stats: unknown; errorCount: number; detailsJson: unknown }> {
  // Polls until the run is done, up to a deadline: a slow runner takes longer than a fixed few
  // polls (#3170).
  const deadline = Date.now() + PROVIDER_SYNC_RUN_DEADLINE_MS;
  while (Date.now() < deadline) {
    const row = await getPrisma().providerSyncRun.findUnique({
      where: { id: syncRunId },
      select: { status: true, outcomeCode: true, errorMessage: true, stats: true, errorCount: true, detailsJson: true },
    });
    if (row && row.status !== 'SUBMITTED' && row.status !== 'IN_PROGRESS') {
      return row;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }

  throw new Error(`Provider sync run ${syncRunId} did not finish within ${String(PROVIDER_SYNC_RUN_DEADLINE_MS)} ms.`);
}

describe('Contract verification (root admin)', () => {
  beforeAll(async () => {
    await setupIntegrationTests();
  });

  afterAll(async () => {
    await cleanupTestData();
    await teardownIntegrationTests();
  });

  it('refuses one sync run\'s details, raw provider payload included, to a non-root-admin with 403', async () => {
    const run = await getPrisma().providerSyncRun.create({
      data: {
        kind: 'SCORES',
        trigger: 'SCHEDULE',
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        status: 'COMPLETED',
        detailsJson: { providerPayload: { rawCaptured: true, rawTruncated: false, raw: [] } },
      },
    });
    const ordinaryUser = await createTestUser({ displayName: 'Contract Non Admin Sync Run Reader' });

    const forbidden = await getApp().inject({
      method: 'GET',
      url: `/api/v1/ingestion/sync-runs/${run.id}`,
      headers: ordinaryUser.headers,
    });

    expect(forbidden.statusCode).toBe(403);
    expect(zErrorEnvelope.safeParse(forbidden.json()).success).toBe(true);
    expect(forbidden.json<ErrorEnvelope>().error.code).toBe('ROOT_ADMIN_ACCESS_REQUIRED');
    expect(forbidden.body).not.toContain('providerPayload');
    await getPrisma().providerSyncRun.delete({ where: { id: run.id } });
  });

  // #1348 — a participant's feed ids are the root admin's read.
  it('refuses a participant\'s feed ids to a non-root-admin with 403', async () => {
    const member = await createTestUser({ displayName: 'Contract Non Admin Catalog Reader' });
    const url = `/api/v1/participants/${randomUUID()}/provider-mappings`;
    const refused = await getApp().inject({ method: 'GET', url, headers: member.headers });
    expect(zErrorEnvelope.safeParse(refused.json()).success).toBe(true);
    expect({ status: refused.statusCode, code: refused.json<ErrorEnvelope>().error.code }).toEqual({ status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });

  // #3974 — how a loader of a provider's documents finds the event a document is for: the root admin's read alone.
  it('answers a sport league\'s events a provider names by one id with their ids and statuses to a root admin, and 403 to a member', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Contract Root Admin Provider Id Reader', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Contract Member Provider Id Reader' });
    const url = `/api/v1/events/at-provider-id?sportLeagueId=${randomUUID()}&providerCode=BALLDONTLIE&externalId=nothing-has-it`;

    const answered = await getApp().inject({ method: 'GET', url, headers: rootAdmin.headers });
    expect(answered.statusCode).toBe(200);
    expect(SportEventsAtProviderIdResponseSchema.safeParse(answered.json()).success).toBe(true);
    expect(answered.json()).toEqual({ events: [] });

    const refused = await getApp().inject({ method: 'GET', url, headers: member.headers });
    expect(zErrorEnvelope.safeParse(refused.json()).success).toBe(true);
    expect({ status: refused.statusCode, code: refused.json<ErrorEnvelope>().error.code }).toEqual({ status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });

  it('root-admin user reads match their DTOs on happy paths', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Happy Path User',
      isRootAdmin: true,
    });
    const targetUser = await createTestUser({
      displayName: 'Root Admin Managed User',
    });

    // The completed run was submitted after the failed one but started before it: the list
    // orders by submission, newest first (#1174).
    const submittedAt = Date.now();
    // A run's sport is its sport league's (#2042).
    const golfLeagueId = await fixtureTourId(getPrisma());
    await getPrisma().providerSyncRun.createMany({
      data: [
        {
          kind: 'SCORES',
          trigger: 'SCHEDULE',
          id: '11111111-1111-1111-1111-111111111111',
          providerId: BALLDONTLIE_TEST_PROVIDER_ID,
          sportLeagueId: golfLeagueId,
          status: 'COMPLETED',
          startedAt: new Date('2026-04-09T10:00:00.000Z'),
          completedAt: new Date('2026-04-09T10:01:00.000Z'),
          createdAt: new Date(submittedAt - 60_000),
          stats: { recordsProcessed: 42 },
          changedCount: 1,
          detailsJson: {
            jobPayload: {
              jobType: 'EVENT_PARTICIPANTS_SYNC', providerCode: ProviderCode.BALLDONTLIE, sport: 'GOLF',
              status: 'COMPLETED', recordsProcessed: 42, errors: 0, errorLog: [], warnings: [],
            },
            writeDiagnostics: {
              summary: { total: 42, unchanged: 41, created: 1, updated: 0, deleted: 0 },
              rows: [
                { entityType: 'SportEventParticipant', disposition: 'CREATED' },
                { entityType: 'AdminOverride', disposition: 'HELD', adminOverrideId: '33333333-3333-4333-8333-333333333333', internalId: '44444444-4444-4444-8444-444444444444' },
              ],
            },
          },
        },
        {
          kind: 'SCORES',
          trigger: 'SCHEDULE',
          id: '22222222-2222-2222-2222-222222222222',
          providerId: BALLDONTLIE_TEST_PROVIDER_ID,
          sportLeagueId: golfLeagueId,
          status: 'FAILED',
          startedAt: new Date('2026-04-10T10:00:00.000Z'),
          completedAt: new Date('2026-04-10T10:00:30.000Z'),
          createdAt: new Date(submittedAt - 120_000),
          errorMessage: 'Transient provider timeout',
          errorCount: 1,
        },
      ],
    });

    const detailRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/users/${rootAdmin.user.id}`,
      headers: rootAdmin.headers,
    });
    expect(detailRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(detailRes.json()).success).toBe(true);
    // #202 step 3.4 — `{ user }`, and no `viewerAuthority` block (A8). Of its three flags two
    // were constants on a root-admin-only route, and `self` is `user.id === me.id`.
    expect(detailRes.json<UserResponse>().user.id).toBe(rootAdmin.user.id);
    expect(detailRes.json()).not.toHaveProperty('viewerAuthority');

    // #3132: the role is part of the one profile save.
    const setRootAdminRes = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${targetUser.user.id}/profile`,
      headers: rootAdmin.headers,
      payload: { email: targetUser.user.email, firstName: targetUser.user.firstName, lastName: targetUser.user.lastName, isRootAdmin: true },
    });
    expect(setRootAdminRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(setRootAdminRes.json()).success).toBe(true);
    expect(setRootAdminRes.json<UserResponse>().user.isRootAdmin).toBe(true);

    const resetPasswordRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/users/${targetUser.user.id}/reset-password`,
      headers: rootAdmin.headers,
      payload: {
        reason: 'Contract verification',
      },
    });
    expect(resetPasswordRes.statusCode).toBe(200);
    expect(UserResetPasswordResponseSchema.safeParse(resetPasswordRes.json()).success).toBe(true);
    expect(resetPasswordRes.json<UserResetPasswordResponse>().outcome).toBe('SENT');

    const setStatusRes = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/users/${targetUser.user.id}/status`,
      headers: rootAdmin.headers,
      payload: { status: 'SUSPENDED' },
    });
    expect(setStatusRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(setStatusRes.json()).success).toBe(true);
    expect(setStatusRes.json<UserResponse>().user.status).toBe('SUSPENDED');

    const deleteUserRes = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/users/${targetUser.user.id}`,
      headers: rootAdmin.headers,
      payload: {
        email: targetUser.user.email,
        reason: 'Contract verification cleanup',
      },
    });
    expect(deleteUserRes.statusCode).toBe(200);
    expect(SuccessResponseSchema.safeParse(deleteUserRes.json()).success).toBe(true);
    expect(await getPrisma().user.findUnique({ where: { id: targetUser.user.id } })).toBeNull();

    const syncRunRes = await getApp().inject({
      method: 'GET',
      url: '/api/v1/ingestion/sync-runs/11111111-1111-1111-1111-111111111111',
      headers: rootAdmin.headers,
    });
    expect(syncRunRes.statusCode).toBe(200);
    expect(ProviderSyncRunDetailDtoSchema.safeParse(syncRunRes.json()).success).toBe(true);
    expect(syncRunRes.json<ProviderSyncRunDetailDto>()).toMatchObject({
      id: '11111111-1111-1111-1111-111111111111',
      outcomeCode: null,
      details: {
        jobPayload: { recordsProcessed: 42 },
        writeDiagnostics: { summary: { total: 42, created: 1 } },
      },
    });
    // A change row carries no id of its own (#3283): it is named by the ids of what it is about, an
    // override's row by its adminOverrideId beside the row it stands on.
    expect(syncRunRes.json<ProviderSyncRunDetailDto>().details?.writeDiagnostics?.rows).toEqual([
      { entityType: 'SportEventParticipant', disposition: 'CREATED' },
      { entityType: 'AdminOverride', disposition: 'HELD', adminOverrideId: '33333333-3333-4333-8333-333333333333', internalId: '44444444-4444-4444-8444-444444444444' },
    ]);

    const noDetailsRes = await getApp().inject({
      method: 'GET',
      url: '/api/v1/ingestion/sync-runs/22222222-2222-2222-2222-222222222222',
      headers: rootAdmin.headers,
    });
    expect(noDetailsRes.statusCode).toBe(200);
    expect(ProviderSyncRunDetailDtoSchema.safeParse(noDetailsRes.json()).success).toBe(true);
    expect(noDetailsRes.json<ProviderSyncRunDetailDto>().details).toBeNull();

    const missingRunRes = await getApp().inject({
      method: 'GET',
      url: '/api/v1/ingestion/sync-runs/ffffffff-ffff-4fff-8fff-ffffffffffff',
      headers: rootAdmin.headers,
    });
    expect(missingRunRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(missingRunRes.json()).success).toBe(true);
    expect(missingRunRes.json<ErrorEnvelope>().error.code).toBe('SYNC_RUN_NOT_FOUND');
  });

  it('root-admin platform-config and contest-template routes match their DTOs on happy paths', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Config Contract User',
      isRootAdmin: true,
    });

    const ingestionReadRes = await getApp().inject({
      method: 'GET',
      url: '/api/v1/platform/ingestion-schedule',
      headers: rootAdmin.headers,
    });
    expect(ingestionReadRes.statusCode).toBe(200);
    expect(IngestionScheduleSchema.safeParse(ingestionReadRes.json()).success).toBe(true);
    // One schedule for every sport a running provider covers (#1997): the policies, with no sports list.
    expect(ingestionReadRes.json<IngestionSchedule>()).not.toHaveProperty('scheduledSports');
    // Each sync says whether it runs and has a switch (#2086): the field sync has none and always runs.
    const read = ingestionReadRes.json<IngestionSchedule>();
    expect(read.FIELD).toEqual(expect.objectContaining({ runs: true, switchable: false }));
    expect(read.FIELD).not.toHaveProperty('enabled');
    expect(read.SCORES).toEqual(expect.objectContaining({ enabled: read.SCORES.runs, switchable: true }));

    const ingestionUpdateRes = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/platform/ingestion-schedule',
      headers: rootAdmin.headers,
      payload: {
        SCORES: {
          intervals: { IN_SEASON: { intervalSeconds: 45 } },
        },
      },
    });
    expect(ingestionUpdateRes.statusCode).toBe(200);
    expect(IngestionScheduleSchema.safeParse(ingestionUpdateRes.json()).success).toBe(true);
    expect(ingestionUpdateRes.json<IngestionSchedule>().SCORES.intervals.IN_SEASON).toEqual({ unit: 'SECONDS', every: 45, everySeconds: 45 });

    // The Season lead (#2259): a change of the lead alone saves, and a lead past its cap is refused.
    expect(read.seasonLeadDays).toBe(14);
    const leadOnly = (seasonLeadDays: number) => getApp().inject({
      method: 'PUT',
      url: '/api/v1/platform/ingestion-schedule',
      headers: rootAdmin.headers,
      payload: { seasonLeadDays },
    });
    const leadRes = await leadOnly(21);
    expect(leadRes.statusCode).toBe(200);
    expect(IngestionScheduleSchema.safeParse(leadRes.json()).success).toBe(true);
    expect(leadRes.json<IngestionSchedule>()).toEqual(expect.objectContaining({ seasonLeadDays: 21, SCORES: expect.objectContaining({ intervals: expect.objectContaining({ IN_SEASON: { unit: 'SECONDS', every: 45, everySeconds: 45 } }) }) }));
    expect([(await leadOnly(61)).statusCode, (await leadOnly(-1)).statusCode]).toEqual([400, 400]);
    expect((await leadOnly(14)).statusCode).toBe(200);

    // The next-Season lead (#3303): one platform value, saved alone, refused outside 1 to 365 days.
    expect(read.nextSeasonLeadDays).toBe(60);
    const nextLeadOnly = (nextSeasonLeadDays: number) => getApp().inject({
      method: 'PUT',
      url: '/api/v1/platform/ingestion-schedule',
      headers: rootAdmin.headers,
      payload: { nextSeasonLeadDays },
    });
    const nextLeadRes = await nextLeadOnly(90);
    expect(nextLeadRes.statusCode).toBe(200);
    expect(nextLeadRes.json<IngestionSchedule>()).toEqual(expect.objectContaining({ nextSeasonLeadDays: 90, seasonLeadDays: 14 }));
    expect([(await nextLeadOnly(0)).statusCode, (await nextLeadOnly(366)).statusCode]).toEqual([400, 400]);
    expect((await nextLeadOnly(60)).statusCode).toBe(200);

    const templateListRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/contest-config-templates/?sportLeagueId=${(await getPrisma().sportLeague.findFirstOrThrow({ where: { name: 'PGA TOUR' }, select: { id: true } })).id}`,
      headers: rootAdmin.headers,
    });
    expect(templateListRes.statusCode).toBe(200);
    expect(ContestConfigTemplateListResponseSchema.safeParse(templateListRes.json()).success).toBe(true);
    const template = expectDefined(templateListRes.json<ContestConfigTemplateListResponse>().templates.at(0), 'a contest template');
    const templateId = template.id;

    // #248 — the write left /api/v1/admin and the admin-auth plugin, and stays root-admin only.
    const member = await createTestUser({ displayName: 'Template Write Non Admin' });
    const forbiddenRes = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/contest-config-templates/${templateId}`,
      headers: member.headers,
      payload: { description: 'Must not land.' },
    });
    expect(forbiddenRes.statusCode).toBe(403);
    expect(forbiddenRes.json<ErrorEnvelope>().error.code).toBe('ROOT_ADMIN_ACCESS_REQUIRED');

    try {
      const templateUpdateRes = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/contest-config-templates/${templateId}`,
        headers: rootAdmin.headers,
        payload: {
          description: 'Updated through contract verification.',
        },
      });
      expect(templateUpdateRes.statusCode).toBe(200);
      expect(ContestConfigTemplateResponseSchema.safeParse(templateUpdateRes.json()).success).toBe(true);
      expect(templateUpdateRes.json<ContestConfigTemplateResponse>().template.description).toBe('Updated through contract verification.');
    } finally {
      await getPrisma().contestConfigTemplate.update({
        where: { id: templateId },
        data: {
          name: template.name,
          description: template.description,
          sortOrder: template.sortOrder,
          isDefault: template.isDefault,
          active: template.active,
        },
      });
    }
  });

  it('root-admin league lifecycle routes match their DTOs on happy paths', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin League Lifecycle User',
      isRootAdmin: true,
    });
    const league = await getPrisma().league.create({
      data: {
        cupName: 'Test Cup', leagueCode: 'ADMINLIFE1',
        name: 'Root Admin Lifecycle League',
        description: 'Managed through contract verification.',
        iconKey: 'TROPHY',
      },
    });
    await getPrisma().leagueMembership.create({
      data: {
        leagueId: league.id,
        userId: rootAdmin.user.id,
        role: 'COMMISSIONER',
        status: 'ACTIVE',
      },
    });

    const listRes = await getApp().inject({
      method: 'GET',
      // Customers is the root admin's read of every league (#1896).
      url: '/api/v1/customers/leagues',
      headers: rootAdmin.headers,
    });
    expect(listRes.statusCode).toBe(200);
    expect(CustomerLeagueListResponseSchema.parse(listRes.json()).leagues.some((item) => item.id === league.id)).toBe(true);

    const inactivateRes = await getApp().inject({
      method: 'POST',
      // The league routes always served root admins — `COMMISSIONER` access admits them — so
      // the `/admin/leagues/*` duplicates are gone and these are the same operations.
      url: `/api/v1/leagues/${league.id}/inactivate`,
      headers: withoutJsonBodyHeaders(rootAdmin.headers),
    });
    expect(inactivateRes.statusCode).toBe(200);
    expect(LeagueResponseSchema.safeParse(inactivateRes.json()).success).toBe(true);
    expect(inactivateRes.json<LeagueResponse>().league.id).toBe(league.id);
    expect(inactivateRes.json<LeagueResponse>().league.status).toBe(LeagueStatus.INACTIVE);

    const deleteRes = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/leagues/${league.id}`,
      headers: rootAdmin.headers,
      payload: {
        leagueCode: 'ADMINLIFE1',
      },
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json<SuccessResponse>().success).toBe(true);
    expect(await getPrisma().league.findUnique({ where: { id: league.id } })).toBeNull();
  });


  it('pool-master-rop.68.1.2 root-admin provider operational routes match their DTOs on happy paths, and every retired provider route answers 404', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Provider Ops User',
      isRootAdmin: true,
    });

    const contractEvent = await createSlottedEvent(getPrisma(), { ...(await freshEventEdition(getPrisma())), name: 'Contract Masters', venue: 'Contract National', location: 'Augusta, GA', status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-04-10T15:00:00.000Z'), endsAt: new Date('2026-04-14T21:00:00.000Z') }] });
    await mapEventToProvider(getPrisma(), contractEvent.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: 'event-1' });

    await getPrisma().providerSyncRun.upsert({
      where: {
        id: '33333333-3333-3333-3333-333333333333',
      },
      create: {
        kind: 'SCORES',
        trigger: 'SCHEDULE',
        id: '33333333-3333-3333-3333-333333333333',
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        sportEventId: contractEvent.id,
        // The event's own league: a run on an event records it (#2042 reads the run's sport there).
        sportLeagueId: await fixtureTourId(getPrisma()),
        status: 'COMPLETED',
        startedAt: new Date('2026-04-09T10:00:00.000Z'),
        completedAt: new Date('2026-04-09T10:02:00.000Z'),
        stats: { recordsProcessed: 12 },
      },
      update: {
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        sportEventId: contractEvent.id,
        // The event's own league: a run on an event records it (#2042 reads the run's sport there).
        sportLeagueId: await fixtureTourId(getPrisma()),
        status: 'COMPLETED',
        startedAt: new Date('2026-04-09T10:00:00.000Z'),
        completedAt: new Date('2026-04-09T10:02:00.000Z'),
        stats: { recordsProcessed: 12 },
      },
    });
    await getPrisma().providerSyncRun.deleteMany({
      where: {
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        id: {
          not: '33333333-3333-3333-3333-333333333333',
        },
      },
    });

    const app = await buildIngestionApp(new OperationalContractProvider());

    try {
      const providersRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ingestion/providers',
        headers: rootAdmin.headers,
      });
      expect(providersRes.statusCode).toBe(200);
      expect(ProviderListResponseSchema.safeParse(providersRes.json()).success).toBe(true);
      // BALLDONTLIE's row lists too, not running here (#1997): the registered provider is found by its id.
      expect(providersRes.json<ProviderListResponse>().providers.find((summary) => summary.providerCode === ProviderCode.BALLDONTLIE)).toMatchObject({
        providerCode: ProviderCode.BALLDONTLIE,
        status: 'HEALTHY',
        // Its events are those of the leagues it syncs (#2614), and no league here selects it.
        activeEventCount: 0,
        // requestsPerMinute and webhooksEnabled are the BALLDONTLIE Provider row's (#1997), checked where it is.
        syncedSportLeagueCount: 0,
        rateLimitedJobsLast24h: 0,
      });

      const syncRunRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ingestion/sync-runs/33333333-3333-3333-3333-333333333333',
        headers: rootAdmin.headers,
      });
      expect(syncRunRes.statusCode).toBe(200);
      expect(ProviderSyncRunDetailDtoSchema.safeParse(syncRunRes.json()).success).toBe(true);
      expect(syncRunRes.json<ProviderSyncRunDetailDto>()).toMatchObject({ id: '33333333-3333-3333-3333-333333333333', eventId: 'event-1' });

      const syncTarget = await syncedEvent('contract-sync-event');
      const eventSyncRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${syncTarget.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['SCORES'] },
      });
      expect(eventSyncRes.statusCode).toBe(202);
      expect(ProviderManualSyncSubmissionResponseSchema.safeParse(eventSyncRes.json()).success).toBe(true);
      expect(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().sport).toBe('GOLF');
      expect(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().eventId).toBe('contract-sync-event');
      expect(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().requestedKinds).toEqual(['SCORES']);
      expect(typeof eventSyncRes.json<ProviderManualSyncSubmissionResponse>().submittedAt).toBe('string');
      expect(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().syncRuns.length).toBeGreaterThanOrEqual(1);
      expect(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().syncRuns[0]?.status).toBe('SUBMITTED');
      await waitForProviderSyncRun(eventSyncRes.json<ProviderManualSyncSubmissionResponse>().syncRuns[0]?.id);

      // An event sync takes the event's FIELD or SCORES kind (#2093): a league's EVENTS, the old
      // feed names (#125, #126, #2093) and the old `feeds` list are all refused.
      const oldFeedsRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${syncTarget.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { feeds: ['EVENTPARTICIPANTS'] },
      });
      expect(oldFeedsRes.statusCode).toBe(400);
      // EVENTS is the one ProviderSyncKind an event sync leaves out: a league syncs its events.
      const leagueKindRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${syncTarget.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['EVENTS'] },
      });
      expect(leagueKindRes.statusCode).toBe(400);
      for (const retiredFeed of ['EVENTPARTICIPANTS', 'EVENTLIVESCORES', 'PARTICIPANTRANKINGS', 'EVENTSCHEDULE', 'EVENTRESULTS']) {
        const retiredFeedRes = await app.inject({
          method: 'POST',
          url: `/api/v1/ingestion/events/${syncTarget.id}/sync`,
          headers: withoutJsonBodyHeaders(rootAdmin.headers),
          payload: { kinds: [retiredFeed] },
        });
        expect(retiredFeedRes.statusCode).toBe(400);
      }

      // #126 — with every feed event-scoped, the sport-level sync route is gone.
      const sportSyncRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ingestion/sports/GOLF/sync',
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: {
          kinds: ['EVENTSCHEDULE'],
        },
      });
      expect(sportSyncRes.statusCode).toBe(404);

      // The stale provider event cleanup is retired with the sync that made stale events.
      const cleanupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ingestion/stale-events/cleanup',
        headers: rootAdmin.headers,
        payload: { mode: 'DRY_RUN' },
      });
      expect(cleanupRes.statusCode).toBe(404);

      // #2004 — only the sync gives an event its provider id: the catalog browse, the create from
      // a provider event, the score-source link and unlink, and the sport-scoped event sync are gone.
      const someId = '00000000-0000-4000-8000-0000000000e1';
      const retired = await Promise.all([
        app.inject({ method: 'GET', url: `/api/v1/ingestion/providers/${someId}/catalog-events`, headers: withoutJsonBodyHeaders(rootAdmin.headers) }),
        app.inject({ method: 'POST', url: '/api/v1/events/from-provider-event', headers: rootAdmin.headers, payload: {} }),
        app.inject({ method: 'PUT', url: `/api/v1/events/${someId}/score-source`, headers: rootAdmin.headers, payload: {} }),
        app.inject({ method: 'DELETE', url: `/api/v1/events/${someId}/score-source`, headers: withoutJsonBodyHeaders(rootAdmin.headers) }),
        app.inject({ method: 'POST', url: `/api/v1/ingestion/sports/GOLF/events/${someId}/sync`, headers: rootAdmin.headers, payload: { kinds: ['SCORES'] } }),
      ]);
      expect(retired.map((res) => res.statusCode)).toEqual([404, 404, 404, 404, 404]);
    } finally {
      await app.close();
    }
  });

  it('records a manual zero-data sync COMPLETED with its counts and the raw provider payload', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Sync Diagnostics Contract User',
      isRootAdmin: true,
    });
    await getPrisma().providerSyncRun.deleteMany({
      where: { providerId: BALLDONTLIE_TEST_PROVIDER_ID },
    });
    const app = await buildIngestionApp(new EmptyDiagnosticsProvider());

    try {
      const target = await syncedEvent('empty-diagnostics-event');
      const prepareSyncRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${target.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['SCORES'] },
      });
      expect(prepareSyncRes.statusCode).toBe(202);
      expect(ProviderManualSyncSubmissionResponseSchema.safeParse(prepareSyncRes.json()).success).toBe(true);
      const syncRunId = prepareSyncRes.json<ProviderManualSyncSubmissionResponse>().syncRuns[0]?.id;

      const completedRun = await waitForProviderSyncRun(syncRunId);
      expect(completedRun.status).toBe('COMPLETED');
      expect(completedRun.detailsJson).toEqual(
        expect.objectContaining({
          jobPayload: expect.objectContaining({
            recordsProcessed: 0,
            status: 'COMPLETED',
          }),
          providerPayload: expect.objectContaining({
            rawCaptured: true,
            raw: [
              expect.objectContaining({
                path: '/test/scores',
                raw: { contestants: [] },
              }),
            ],
          }),
          writeDiagnostics: { summary: { total: 0, unchanged: 0, created: 0, updated: 0, deleted: 0 }, rows: [] },
        }),
      );
      expect(completedRun).toMatchObject({
        errorCount: 0,
        stats: expect.objectContaining({
          providerRecordsReturned: 0,
          liveScoreUpdatesReturned: 0,
        }),
      });
    } finally {
      await app.close();
    }
  });

  it('pool-master-rop.68.1.6: root-admin routes expose stable not-found error codes', async () => {
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Contract User',
      isRootAdmin: true,
    });

    const userRes = await getApp().inject({
      method: 'GET',
      url: '/api/v1/users/00000000-0000-0000-0000-000000000000',
      headers: rootAdmin.headers,
    });
    expect(userRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(userRes.json()).success).toBe(true);
    expect(userRes.json<ErrorEnvelope>().error.code).toBe('USER_NOT_FOUND');

    const missingRoleChangeRes = await getApp().inject({
      method: 'PUT',
      url: '/api/v1/users/00000000-0000-0000-0000-000000000000/profile',
      headers: rootAdmin.headers,
      payload: { email: 'missing-role-change@integration.test', firstName: 'Missing', lastName: 'User', isRootAdmin: true },
    });
    expect(missingRoleChangeRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(missingRoleChangeRes.json()).success).toBe(true);
    expect(missingRoleChangeRes.json<ErrorEnvelope>().error.code).toBe('USER_NOT_FOUND');

    const missingResetPasswordRes = await getApp().inject({
      method: 'POST',
      url: '/api/v1/users/00000000-0000-0000-0000-000000000000/reset-password',
      headers: rootAdmin.headers,
      payload: {},
    });
    expect(missingResetPasswordRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(missingResetPasswordRes.json()).success).toBe(true);
    expect(missingResetPasswordRes.json<ErrorEnvelope>().error.code).toBe('USER_NOT_FOUND');

    const missingDeleteUserRes = await getApp().inject({
      method: 'DELETE',
      url: '/api/v1/users/00000000-0000-0000-0000-000000000000',
      headers: rootAdmin.headers,
      payload: {
        email: 'missing@example.com',
      },
    });
    expect(missingDeleteUserRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(missingDeleteUserRes.json()).success).toBe(true);
    expect(missingDeleteUserRes.json<ErrorEnvelope>().error.code).toBe('USER_NOT_FOUND');

    const app = await buildIngestionApp(new OperationalContractProvider());

    try {
      // An event sync names the event by its own id (#2004): one no event has is not found, and a
      // test event, which its provider has no id for, is not linked.
      const syncOf = (eventId: string) => app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${eventId}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['SCORES'] },
      });
      const testEvent = await createSlottedEvent(getPrisma(), { ...(await freshEventEdition(getPrisma())), name: 'Contract Test Event', slots: [{ startsAt: new Date('2026-04-10T15:00:00.000Z') }] });
      const missingEventRes = await syncOf(randomUUID());
      const unlinkedEventRes = await syncOf(testEvent.id);
      expect([missingEventRes.statusCode, unlinkedEventRes.statusCode]).toEqual([404, 409]);
      expect(zErrorEnvelope.parse(missingEventRes.json()).error.code).toBe('EVENT_NOT_FOUND');
      expect(zErrorEnvelope.parse(unlinkedEventRes.json()).error.code).toBe('EVENT_NOT_LINKED');

      // A linked event asked for a kind it cannot run now (#2238): live scores of a cancelled event.
      const cancelledEvent = await syncedEvent('contract-cancelled-event', SportEventStatus.CANCELLED);
      const notYetRes = await syncOf(cancelledEvent.id);
      expect(notYetRes.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(notYetRes.json()).error.code).toBe('EVENT_SYNC_KIND_UNAVAILABLE');

      // A completed event's field sync past its league's correction window (#2357): refused,
      // queuing nothing, since it would write today's Season facts into an old event.
      const oldEvent = await syncedEvent('contract-old-event', SportEventStatus.COMPLETED, {
        startsAt: new Date('2025-01-02T15:00:00.000Z'), endsAt: new Date('2025-01-05T00:00:00.000Z'),
      });
      const oldFieldRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${oldEvent.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['FIELD'] },
      });
      expect([oldFieldRes.statusCode, zErrorEnvelope.parse(oldFieldRes.json()).error.code]).toEqual([409, 'EVENT_SYNC_KIND_UNAVAILABLE']);
      await expect(getPrisma().backgroundJob.count({ where: { sportEventId: oldEvent.id } })).resolves.toBe(0);

      const inactivateMissingLeagueRes = await getApp().inject({
        method: 'POST',
        url: '/api/v1/leagues/00000000-0000-0000-0000-000000000000/inactivate',
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
      });
      expect(inactivateMissingLeagueRes.statusCode).toBe(404);
      expect(zErrorEnvelope.safeParse(inactivateMissingLeagueRes.json()).success).toBe(true);
      expect(inactivateMissingLeagueRes.json<ErrorEnvelope>().error.code).toBe('LEAGUE_NOT_FOUND');

      const deleteMissingLeagueRes = await getApp().inject({
        method: 'DELETE',
        url: '/api/v1/leagues/00000000-0000-0000-0000-000000000000',
        headers: rootAdmin.headers,
        payload: {
          leagueCode: 'MISSING01',
        },
      });
      expect(deleteMissingLeagueRes.statusCode).toBe(404);
      expect(zErrorEnvelope.safeParse(deleteMissingLeagueRes.json()).success).toBe(true);
      expect(deleteMissingLeagueRes.json<ErrorEnvelope>().error.code).toBe('LEAGUE_NOT_FOUND');
    } finally {
      await app.close();
    }
  });

  it('refuses a manual sync of an event whose provider is not running here with 404 SPORT_PROVIDER_NOT_FOUND, queuing no job', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Missing Provider Sync User', isRootAdmin: true });
    // An environment with no BALLDONTLIE adapter (no key set) still holds events BALLDONTLIE syncs.
    const app = await buildIngestionApp(null);
    try {
      const event = await syncedEvent('contract-provider-not-running');

      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/events/${event.id}/sync`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
        payload: { kinds: ['SCORES'] },
      });

      expect([res.statusCode, zErrorEnvelope.parse(res.json()).error.code]).toEqual([404, 'SPORT_PROVIDER_NOT_FOUND']);
      await expect(getPrisma().backgroundJob.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    } finally {
      await app.close();
    }
  });

  it('pool-master-z3l, plans/147: the sport-league, participant and event operations golf administration uses match their DTOs on happy paths', async () => {
    // plans/124 §8 — a happy-path contract case per operation this epic adds to
    // the golf admin module. Drives one coherent authoring flow (tour -> players
    // -> tournament in the current Season -> field/tiers/rounds reads -> the league's
    // Seasons) through getApp().inject() and safeParses every response against its
    // published schema. Golf admin rows are not covered by cleanupTestData(), so
    // this test tears down everything it creates child-first in a finally block.
    const rootAdmin = await createTestUser({
      displayName: 'Root Admin Golf Contract User',
      isRootAdmin: true,
    });
    const stamp = Date.now().toString().slice(-8);

    await getPrisma().sport.upsert({
      where: { sport: 'GOLF' },
      create: {
        sport: 'GOLF',
        ...sportRowKeys('GOLF'),
      },
      update: {},
    });

    const created = {
      sportLeagueId: '',
      eventIds: [] as string[],
      participantIds: [] as string[],
    };

    try {
      // --- POST /sport-leagues (404) — removed (#2075): a sport league comes only from a migration ---
      const removedCreateRes = await getApp().inject({
        method: 'POST',
        url: '/api/v1/sport-leagues',
        headers: rootAdmin.headers,
        payload: { ...sportPlay(Sport.GOLF), timeZone: 'UTC', sport: 'GOLF', name: `Z3L Contract Tour ${stamp}` },
      });
      expect(removedCreateRes.statusCode).toBe(404);
      const leagueId = (await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Z3L Contract Tour ${stamp}`, championshipYear: 2081 })).id;
      created.sportLeagueId = leagueId;
      // A migration adds a league's Seasons and the daily recompute makes one current; the test's own league stands in.
      const currentSeasonId = await withCurrentSeason(getPrisma(), leagueId, 2081);

      // --- listSportLeagues (200) --------------------------------------------
      const leagueListRes = await getApp().inject({
        method: 'GET',
        url: '/api/v1/sport-leagues?sport=GOLF',
        headers: rootAdmin.headers,
      });
      expect(leagueListRes.statusCode).toBe(200);
      expect(SportLeagueListResponseSchema.safeParse(leagueListRes.json()).success).toBe(true);
      expect(
        leagueListRes.json<SportLeagueListResponse>().sportLeagues.some((l) => l.id === leagueId),
      ).toBe(true);
      // The sport leagues alone: the contest types pages read the catalog (#3977, #3982).
      expect(leagueListRes.json()).not.toHaveProperty('sports');

      // --- getSportLeagueSettings (200: { sportLeague }) --------------------------
      const leagueRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/settings`, headers: rootAdmin.headers });
      expect(leagueRes.statusCode).toBe(200);
      expect(SportLeagueSettingsResponseSchema.safeParse(leagueRes.json()).success).toBe(true);
      // The league's whole read is gone: each screen asks for its own part of it (#4022).
      expect((await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}`, headers: rootAdmin.headers })).statusCode).toBe(404);

      // --- listSports (200) ------------------------------------------------------
      const sportListRes = await getApp().inject({ method: 'GET', url: '/api/v1/sports', headers: rootAdmin.headers });
      expect(sportListRes.statusCode).toBe(200);
      expect(SportListResponseSchema.safeParse(sportListRes.json()).success).toBe(true);

      // --- listSportLeagueOverviews (200) — the Sports page (#1847) -----------
      const overviewRes = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });
      expect(overviewRes.statusCode).toBe(200);
      const overview = SportLeagueOverviewListResponseSchema.safeParse(overviewRes.json());
      expect(overview.success).toBe(true);
      expect(overview.data?.sportLeagues.some((row) => row.id === leagueId)).toBe(true);

      // Three golf players of the tour, as the roster sync writes them: a participant comes from its league's feed.
      for (let i = 0; i < 3; i += 1) {
        const player = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: leagueId, participantType: 'INDIVIDUAL', name: `Z3L Contract Golfer ${stamp}-${i}`, shortName: `Z${stamp}${i}`, nationality: 'USA' } });
        created.participantIds.push(player.id);
      }

      // --- listSportLeagueParticipants: the tour's roster (200) -----------------
      const rosterRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/sport-leagues/${leagueId}/participants`,
        headers: rootAdmin.headers,
      });
      expect(rosterRes.statusCode).toBe(200);
      expect(SportLeagueParticipantListResponseSchema.safeParse(rosterRes.json()).success).toBe(true);
      expect(rosterRes.json<SportLeagueParticipantListResponse>().participants.map((p) => p.id).sort((a, b) => a.localeCompare(b)))
        .toEqual([...created.participantIds].sort((a, b) => a.localeCompare(b)));

      // --- updateSportLeagueParticipantRankings (200) ---------------------------
      const rankRes = await getApp().inject({
        method: 'PATCH',
        url: `/api/v1/sport-leagues/${leagueId}/participants/rankings`,
        headers: rootAdmin.headers,
        payload: { rankings: [{ participantId: created.participantIds[0], ranking: 1 }] },
      });
      expect(rankRes.statusCode).toBe(200);
      expect(SportLeagueParticipantListResponseSchema.safeParse(rankRes.json()).success).toBe(true);
      expect(rankRes.json<SportLeagueParticipantListResponse>().participants.find((p) => p.id === created.participantIds[0])?.ranking).toBe(1);

      // The sport league's ranking upload is gone: rankings come from the feed (#2008).
      for (const url of [`/api/v1/sport-leagues/${leagueId}/participants/rankings/upload/preview`, `/api/v1/sport-leagues/${leagueId}/participants/rankings/upload`]) {
        const removed = await getApp().inject({ method: 'POST', url, headers: rootAdmin.headers, payload: { rows: [{ participantId: created.participantIds[0], ranking: 2 }] } });
        expect(removed.statusCode).toBe(404);
      }

      // --- createTestSlot (201: { slot }) ------------------------------------
      const testSlotRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/sport-leagues/${leagueId}/test-slots`,
        headers: rootAdmin.headers,
        payload: {
          slotDefinitionId: await testSlotDefinitionId(getPrisma(), leagueId, currentSeasonId),
          label: `Z3L ${stamp}`,
          start: { at: '2081-07-16T08:00:00.000Z', precision: 'DATE_TIME' },
          end: { at: '2081-07-19T20:00:00.000Z', precision: 'DATE_TIME' },
        },
      });
      expect(testSlotRes.statusCode).toBe(201);
      // The response is { slot }: the slot validated against its DTO.
      expect(SportLeagueSeasonSlotDtoSchema.safeParse(testSlotRes.json<{ slot: unknown }>().slot).success).toBe(true);

      // A tournament on the test slot, of four rounds, as a test events document makes one.
      const eventId = (await createEventOnSlots(getPrisma(), {
        sportLeagueId: leagueId,
        sportLeagueSeasonId: currentSeasonId,
        seasonSlotIds: [testSlotRes.json<SportLeagueSeasonSlotResponse>().slot.id],
        name: `Z3L Contract Open ${stamp}`,
        rounds: 4,
        venue: 'Contract Links',
        location: 'Testshire',
        autoLifecycleEnabled: false,
        status: SportEventStatus.DRAFT,
      })).id;
      created.eventIds.push(eventId);
      const tournamentGetRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}`, headers: rootAdmin.headers });
      expect(tournamentGetRes.statusCode).toBe(200);
      expect(SportEventResponseSchema.safeParse(tournamentGetRes.json()).success).toBe(true);
      expect(tournamentGetRes.json<SportEventResponse>().event).toMatchObject({ sportLeagueId: leagueId, sportLeagueSeasonId: currentSeasonId, championshipYear: 2081 });

      // A root admin's read of the one event carries the admin counts a member's never does (#1198, #3974).
      expect(tournamentGetRes.json<SportEventResponse>().event.adminCounts).toMatchObject({ contestCount: 0 });

      // --- listSportLeagueEventOverviews: the league's own list of its events (200) ----
      const tournamentListRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/sport-leagues/${leagueId}/events/overview`,
        headers: rootAdmin.headers,
      });
      expect(tournamentListRes.statusCode).toBe(200);
      expect(SportLeagueEventOverviewListResponseSchema.safeParse(tournamentListRes.json()).success).toBe(true);
      expect(tournamentListRes.json<SportLeagueEventOverviewListResponse>().events.map((e) => e.id)).toEqual([eventId]);

      // --- listEventParticipants / listEventSlotTiers / listEventRounds (200) ----
      const fieldRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}/participants`,
        headers: rootAdmin.headers,
      });
      expect(fieldRes.statusCode).toBe(200);
      expect(SportEventParticipantListResponseSchema.safeParse(fieldRes.json()).success).toBe(true);

      // --- listEventFieldTeams (200, 404): a member's read once released, a root admin's of this draft;
      // the whole field is always a root admin's (403) ----
      const member = await createTestUser();
      const memberFieldRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants`, headers: withoutJsonBodyHeaders(member.headers) });
      expect(memberFieldRes.statusCode).toBe(403);
      expect(memberFieldRes.json()).toMatchObject({ error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED' } });
      const teamsRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/field-teams`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
      expect(teamsRes.statusCode).toBe(200);
      const teams = zEventFieldTeamListResponse.parse(teamsRes.json()).teams;
      const fieldRows = SportEventParticipantListResponseSchema.parse(fieldRes.json()).participants;
      expect(new Map(teams.map((team) => [team.id, [team.participant.name, team.participant.shortName]])))
        .toEqual(new Map(fieldRows.map((row) => [row.id, [row.participant.name, row.participant.shortName ?? null]])));
      const unknownTeamsRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${randomUUID()}/field-teams`, headers: withoutJsonBodyHeaders(member.headers) });
      expect(unknownTeamsRes.statusCode).toBe(404);
      expect(unknownTeamsRes.json()).toMatchObject({ error: { code: 'EVENT_NOT_FOUND' } });

      // --- listEventBracketTeams (200, 403, 404): the root admin's match labels -----------------------
      const bracketTeamsOf = (id: string, headers: Record<string, string>) => getApp().inject({ method: 'GET', url: `/api/v1/events/${id}/bracket-teams`, headers: withoutJsonBodyHeaders(headers) });
      const bracketTeamsRes = await bracketTeamsOf(eventId, rootAdmin.headers);
      expect(bracketTeamsRes.statusCode).toBe(200);
      expect(new Map(zEventBracketTeamListResponse.parse(bracketTeamsRes.json()).teams.map((team) => [team.id, [team.name, team.seedNumber]])))
        .toEqual(new Map(fieldRows.map((row) => [row.id, [row.participant.name, row.seedNumber]])));
      const memberBracketTeamsRes = await bracketTeamsOf(eventId, member.headers);
      expect(memberBracketTeamsRes.statusCode).toBe(403);
      expect(memberBracketTeamsRes.json()).toMatchObject({ error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED' } });
      const unknownBracketTeamsRes = await bracketTeamsOf(randomUUID(), rootAdmin.headers);
      expect(unknownBracketTeamsRes.statusCode).toBe(404);
      expect(unknownBracketTeamsRes.json()).toMatchObject({ error: { code: 'EVENT_NOT_FOUND' } });

      // The field upload is gone: a field's rankings, seeds and withdrawals come from the feed (#2008).
      // Two of the players on the field, as the field sync writes them.
      await seedUnit(getPrisma(), () => createFieldRows(adaptersOver(getPrisma()).sportEventParticipants, eventId, created.participantIds.slice(0, 2).map((participantId) => ({ participantId }))));
      for (const url of [`/api/v1/events/${eventId}/participants/upload/preview`, `/api/v1/events/${eventId}/participants/upload`]) {
        const removed = await getApp().inject({ method: 'POST', url, headers: rootAdmin.headers, payload: { rows: [{ participantId: created.participantIds[0], ranking: 3 }] } });
        expect(removed.statusCode).toBe(404);
      }

      // A ranking or seed past a 32-bit integer is refused by the grid save as validation (400),
      // not a 500 from the database.
      const loadedFieldRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}/participants`,
        headers: rootAdmin.headers,
      });
      const loadedField = loadedFieldRes.json<{ participants: Array<{ id: string; participantId: string }> }>().participants;
      const fieldRowId = loadedField[0].id;
      const oversizedSaveRes = await getApp().inject({
        method: 'PATCH',
        url: `/api/v1/events/${eventId}/participants`,
        headers: rootAdmin.headers,
        payload: { note: 'The league posted it.', participants: [{ sportEventParticipantId: fieldRowId, seedNumber: 2 ** 31 }] },
      });
      expect(oversizedSaveRes.statusCode).toBe(400);
      expect(zErrorEnvelope.safeParse(oversizedSaveRes.json()).success).toBe(true);

      // updateEventParticipants (400): the grid's save does not set a status; that is the row's
      // own status route (#3300).
      const gridStatusRes = await getApp().inject({
        method: 'PATCH',
        url: `/api/v1/events/${eventId}/participants`,
        headers: rootAdmin.headers,
        payload: { note: 'The league posted it.', participants: [{ sportEventParticipantId: fieldRowId, status: 'WITHDRAWN' }] },
      });
      expect(gridStatusRes.statusCode).toBe(400);
      expect(zErrorEnvelope.safeParse(gridStatusRes.json()).success).toBe(true);

      // listEventParticipantAdminActions (200) and setEventParticipantStatus (200): a golfer
      // withdrawn and reinstated through its own route, each move answering the consequence the
      // read offered.
      const movesRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants/${fieldRowId}/admin-actions`, headers: rootAdmin.headers });
      expect(movesRes.statusCode).toBe(200);
      const moves = movesRes.json<FieldRowAdminActionsResponse>();
      expect(moves.moves.map((each) => each.toStatus)).toEqual(['WITHDRAWN', 'ELIMINATED', 'DISQUALIFIED']);
      // A test event's move is the admin's override, as on any event, so it needs a note (#3510, #3870).
      expect(moves.noteRequired).toBe(true);
      const withdrawRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/participants/${fieldRowId}/status`,
        headers: rootAdmin.headers,
        payload: { toStatus: 'WITHDRAWN', note: 'The league posted it.' },
      });
      expect(withdrawRes.statusCode).toBe(200);
      expect(withdrawRes.json<SetFieldRowStatusResponse>()).toEqual({
        sportEventParticipantId: fieldRowId,
        consequence: moves.moves.find((each) => each.toStatus === 'WITHDRAWN'),
      });
      // Back to active is the removal of the admin's override, as on any event: entering the status it held out is refused (#3870).
      const reinstateRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/participants/${fieldRowId}/status`,
        headers: rootAdmin.headers,
        payload: { toStatus: 'ACTIVE', note: 'The league posted it.' },
      });
      expect([reinstateRes.statusCode, reinstateRes.json<ErrorEnvelope>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE']);
      const withdrawal = await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventParticipantId: fieldRowId, status: 'OPEN' }, select: { id: true } });
      const removalRes = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${withdrawal.id}/removal`, headers: { authorization: `Bearer ${rootAdmin.accessToken}` } });
      expect(removalRes.statusCode).toBe(200);
      const missingRowRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/participants/${randomUUID()}/status`,
        headers: rootAdmin.headers,
        payload: { toStatus: 'ACTIVE', note: 'The league posted it.' },
      });
      expect(missingRowRes.statusCode).toBe(404);
      expect(zErrorEnvelope.safeParse(missingRowRes.json()).success).toBe(true);
      const reinstatedRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants`, headers: rootAdmin.headers });
      const reinstated = SportEventParticipantListResponseSchema.safeParse(reinstatedRes.json());
      expect(reinstated.success).toBe(true);
      expect(reinstated.data?.participants.find((row) => row.id === fieldRowId)).toMatchObject({ status: 'ACTIVE' });

      const firstGolferRowId = loadedField.find((row) => row.participantId === created.participantIds[0])?.id;
      const rankSaveRes = await getApp().inject({
        method: 'PATCH',
        url: `/api/v1/events/${eventId}/participants`,
        headers: rootAdmin.headers,
        payload: { note: 'The tour posted the ranking.', participants: [{ sportEventParticipantId: firstGolferRowId, ranking: 3 }] },
      });
      expect(rankSaveRes.statusCode).toBe(200);
      expect(SportEventParticipantListResponseSchema.safeParse(rankSaveRes.json()).success).toBe(true);

      // The tier and price routes take the slot whose set they read and write (#2044): the event's one slot.
      const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      const slotRoute = (path: string) => `/api/v1/events/${eventId}/slots/${seasonSlotId}/${path}`;
      const tiersRes = await getApp().inject({
        method: 'GET',
        url: slotRoute('tiers'),
        headers: rootAdmin.headers,
      });
      expect(tiersRes.statusCode).toBe(200);
      expect(SportEventTierListResponseSchema.safeParse(tiersRes.json()).success).toBe(true);

      const roundsRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}/rounds`,
        headers: rootAdmin.headers,
      });
      expect(roundsRes.statusCode).toBe(200);
      expect(SportEventRoundListResponseSchema.safeParse(roundsRes.json()).success).toBe(true);
      expect(roundsRes.json<SportEventRoundListResponse>().rounds).toHaveLength(4);

      // --- releaseEvent (422 while golfers lack a tier, then 200 once tiered and priced) -
      // A tiered setup over the event's slot: its tiers and prices are what such a contest picks from.
      const { seasonSlot } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
      const tieredSetup = await getPrisma().contestConfigTemplate.create({
        data: { scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()), sportLeagueId: leagueId, templateKey: `z3l-tiered-${stamp}`, coverageMode: 'ONE_SLOT', contestType: 'TIERED', name: 'Tiered', description: 'Tiered', sortOrder: 1, rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules('TIERED'))},
      });
      await getPrisma().contestConfigTemplateSlot.create({ data: { sportLeagueId: leagueId, templateId: tieredSetup.id, sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId } });
      const releaseRefusedRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
      });
      expect(releaseRefusedRes.statusCode).toBe(409);
      expect(zErrorEnvelope.safeParse(releaseRefusedRes.json()).success).toBe(true);
      expect(releaseRefusedRes.json<ErrorEnvelope>().error.code).toBe('SPORT_EVENT_NOT_READY');

      // Two golfers can't fill six tiers, and release refuses an empty tier: play two.
      const twoTiersRes = await getApp().inject({
        method: 'PUT',
        url: slotRoute('tiers'),
        headers: rootAdmin.headers,
        payload: {
          tiers: [
            { tierKey: 'tier-1', tierNumber: 1 },
            { tierKey: 'tier-2', tierNumber: 2 },
          ],
        },
      });
      expect(twoTiersRes.statusCode).toBe(200);

      const autoTierRes = await getApp().inject({
        method: 'POST',
        url: slotRoute('tiers/auto-assign'),
        headers: rootAdmin.headers,
        payload: {},
      });
      expect(autoTierRes.statusCode).toBe(200);

      // Two golfers on two tiers is not the profile's six: the event records the field as spread
      // evenly, with no tier size (#1867), and the response parses with the new field.
      const tieredEventRes = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}`, headers: rootAdmin.headers });
      expect(tieredEventRes.statusCode).toBe(200);
      expect(SportEventResponseSchema.safeParse(tieredEventRes.json()).success).toBe(true);
      expect(tieredEventRes.json<SportEventResponse>().event.tierLayout).toMatchObject({ type: 'EQUAL_GROUPS', tierSize: null, spread: 'EVEN' });

      // --- autoAssignEventSlotPrices: release also needs every active golfer priced (#93) ---
      const autoPriceRes = await getApp().inject({
        method: 'POST',
        url: slotRoute('prices/auto-assign'),
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
      });
      expect(autoPriceRes.statusCode).toBe(200);
      expect(SportEventParticipantListResponseSchema.safeParse(autoPriceRes.json()).success).toBe(true);

      const releaseRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(rootAdmin.headers),
      });
      expect(releaseRes.statusCode).toBe(200);
      // The release answers what it did (#3300); the route's response schema checks its shape.
      expect(releaseRes.json<ReleaseEventResponse>()).toMatchObject({ eventId, consequence: { eventBecomes: 'SCHEDULED', undoable: false } });

      // --- the slot tier routes (#2044): reads 200, every write 409 once the tier-set slot is released ---
      const slotTiersRes = await getApp().inject({ method: 'GET', url: slotRoute('tiers'), headers: rootAdmin.headers });
      expect(slotTiersRes.statusCode).toBe(200);
      expect(SportEventTierListResponseSchema.safeParse(slotTiersRes.json()).success).toBe(true);
      const slotFieldRes = await getApp().inject({ method: 'GET', url: slotRoute('participants'), headers: rootAdmin.headers });
      expect(slotFieldRes.statusCode).toBe(200);
      const slotField = SportEventParticipantListResponseSchema.safeParse(slotFieldRes.json());
      expect(slotField.success).toBe(true);
      const someEntryId = slotField.data?.participants[0]?.id ?? randomUUID();
      const slotWrites = [
        { method: 'PUT', path: 'tiers', payload: { tiers: [{ tierKey: 'tier-1', tierNumber: 1 }] } },
        { method: 'POST', path: 'tiers/auto-assign', payload: {} },
        { method: 'PUT', path: 'tiers/assignments', payload: { assignments: [{ sportEventParticipantId: someEntryId, tierKey: 'tier-1', tierOrderIndex: 1 }], note: null } },
        { method: 'POST', path: 'prices/auto-assign', payload: {} },
      ] as const;
      for (const write of slotWrites) {
        const lockedRes = await getApp().inject({ method: write.method, url: slotRoute(write.path), headers: rootAdmin.headers, payload: write.payload });
        expect([write.path, lockedRes.statusCode, zErrorEnvelope.safeParse(lockedRes.json()).success, lockedRes.json<ErrorEnvelope>().error.code]).toEqual([write.path, 409, true, 'SPORT_EVENT_TIERS_LOCKED']);
      }

      // --- the League page reads (200) (#1865): syncs, events, participants -----
      const leagueSyncsRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/syncs`, headers: rootAdmin.headers });
      expect(leagueSyncsRes.statusCode).toBe(200);
      expect(SportLeagueSyncListResponseSchema.safeParse(leagueSyncsRes.json()).success).toBe(true);
      const leagueEventsRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/events/overview`, headers: rootAdmin.headers });
      expect(leagueEventsRes.statusCode).toBe(200);
      const leagueEvents = SportLeagueEventOverviewListResponseSchema.safeParse(leagueEventsRes.json());
      expect(leagueEvents.success).toBe(true);
      expect(leagueEvents.data?.events.find((row) => row.id === eventId)).toMatchObject({ status: 'SCHEDULED', releaseAtKind: 'ACTUAL', fieldSize: expect.any(Number) });
      const leagueParticipantsRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/participants/overview`, headers: rootAdmin.headers });
      expect(leagueParticipantsRes.statusCode).toBe(200);
      const leagueParticipants = SportLeagueParticipantOverviewListResponseSchema.safeParse(leagueParticipantsRes.json());
      expect(leagueParticipants.success).toBe(true);
      expect(leagueParticipants.data?.participants.length).toBeGreaterThanOrEqual(3);
      const leagueStructureRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/structure`, headers: rootAdmin.headers });
      expect(leagueStructureRes.statusCode).toBe(200);
      expect(SportLeagueStructureResponseSchema.safeParse(leagueStructureRes.json()).success).toBe(true);

      // --- listSportLeagueSeasons (200: { seasons }) — the Structure tab and every Season picker (#2003) ---
      const seasonsRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/seasons`, headers: rootAdmin.headers });
      expect(seasonsRes.statusCode).toBe(200);
      const seasons = SportLeagueSeasonListResponseSchema.safeParse(seasonsRes.json());
      expect(seasons.success).toBe(true);
      // The league's one Season, the 2081 Season the test made current.
      expect(seasons.data?.seasons.map((season) => [season.championshipYear, season.isCurrent])).toEqual([[2081, true]]);
    } finally {
      const prisma = getPrisma();
      if (created.eventIds.length) {
        const seps = await prisma.sportEventParticipant.findMany({
          where: { sportEventId: { in: created.eventIds } },
          select: { id: true },
        });
        const sepIds = seps.map((s) => s.id);
        if (sepIds.length) {
          await prisma.contestEntryPick.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
          // The rounds' FIELD matches name the golfers as sides (#2008).
          await prisma.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: created.eventIds } } });
          await prisma.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
          await prisma.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
          // The golfers' status moves are the admin's overrides on their field rows (#3870).
          await prisma.adminOverride.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
          await prisma.sportEventParticipant.deleteMany({ where: { id: { in: sepIds } } });
        }
        await prisma.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: created.eventIds } } } });
        await prisma.sportEventRound.deleteMany({ where: { sportEventId: { in: created.eventIds } } });
        await prisma.sportEvent.deleteMany({ where: { id: { in: created.eventIds } } });
      }
      if (created.participantIds.length) {
        await prisma.sportLeagueParticipantProviderMapping.deleteMany({
          where: { participantId: { in: created.participantIds } },
        });
      }
      if (created.participantIds.length) {
        await prisma.sportLeagueParticipant.deleteMany({ where: { id: { in: created.participantIds } } });
      }
      if (created.sportLeagueId) {
        await prisma.contestConfigTemplate.deleteMany({ where: { sportLeagueId: created.sportLeagueId } });
        await deleteTestSportLeagues(prisma, [created.sportLeagueId]);
      }
    }
  });

  it('syncLeagueEvents queues the league\'s events sync (202), whose job creates the tour\'s events and shows on listActivity with its EVENTS run; a league no provider syncs is refused with 422, and a Season not of the league with 404', async () => {
    const stamp = Date.now().toString().slice(-8);
    const tour = `SNOW${stamp}`;
    const app = await buildIngestionApp(new TourSlateContractProvider(tour));
    const rootAdmin = await createTestUser({ displayName: 'Root Admin League Sync Contract User', isRootAdmin: true });
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });
    const synced = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Sync Now Tour ${stamp}` } });
    // A migration's league has its Seasons mapped to the provider's, one of them current (#2003).
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, synced.id, 'pga');
    const [seasonId] = await syncSeasonsTo(prisma, synced.id, sportLeagueProviderMappingId, [2085]);
    // Each tournament plays a slot of the Season a template lists, so the sync creates its event.
    for (const code of [`${tour}-alpha`, `${tour}-bravo`]) await syncSlotsFor(prisma, { sportLeagueId: synced.id, sportLeagueProviderMappingId, place: vendor(code), seasonIds: [seasonId] });
    // A tour's tournaments each make an event of their own (#2182).
    await prisma.sportLeagueCompetition.updateMany({ where: { sportLeagueId: synced.id }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    const unsynced = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Sync Now Manual Tour ${stamp}` } });

    try {
      const syncRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/sport-leagues/${synced.id}/events-sync`,
        headers: rootAdmin.headers,
        payload: { sportLeagueSeasonId: seasonId },
      });
      expect(syncRes.statusCode).toBe(202);
      const queued = ActivityJobResponseSchema.parse(syncRes.json()).job;
      expect(queued).toMatchObject({
        type: 'SYNC_LEAGUE_EVENTS', kind: 'SYNC', sportLeagueId: synced.id, sportEventId: null,
        sportLeague: { id: synced.id, name: synced.name }, sportEvent: null,
      });

      const readActivity = async () => {
        const res = await app.inject({ method: 'GET', url: `/api/v1/activity?sportLeagueId=${synced.id}&view=ALL`, headers: rootAdmin.headers });
        expect(res.statusCode).toBe(200);
        return ActivityListResponseSchema.parse(res.json()).jobs;
      };
      // The sync; each event it created has its locks worked out in the sync's own write, so no job is queued for them (#3117).
      const syncOf = (read: readonly { type: string; status: string }[]) => read.find((each) => each.type === 'SYNC_LEAGUE_EVENTS');
      let all = await readActivity();
      for (let tries = 0; syncOf(all)?.status !== 'SUCCEEDED' && tries < 50; tries += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 100); });
        all = await readActivity();
      }
      expect(all.filter((each) => each.type === 'REFRESH_EVENT_DERIVATIONS')).toEqual([]);
      const jobs = all.filter((each) => each.type === 'SYNC_LEAGUE_EVENTS');
      expect(jobs).toHaveLength(1);
      const [job] = jobs;
      expect(job).toMatchObject({ id: queued.id, status: 'SUCCEEDED', result: { sportLeagueSeasonIds: [seasonId], skipped: 0, written: { created: 2, updated: 0, deleted: 0 } } });
      expect(job.syncRunIds).toHaveLength(1);
      // #1861: the admin who asked, what the job changed, and how long its try took.
      expect(queued).toMatchObject({ trigger: 'ADMIN', startedBy: { id: rootAdmin.user.id, displayName: rootAdmin.user.displayName }, startedAt: null, durationSeconds: null });
      expect(job).toMatchObject({
        trigger: 'ADMIN', startedBy: { id: rootAdmin.user.id, displayName: rootAdmin.user.displayName }, changedCount: 2, errorType: null,
        sportLeague: { id: synced.id, name: synced.name },
        startedAt: expect.any(String), durationSeconds: expect.any(Number),
      });

      const runRes = await app.inject({ method: 'GET', url: `/api/v1/ingestion/sync-runs/${job.syncRunIds[0]}`, headers: rootAdmin.headers });
      expect(runRes.statusCode).toBe(200);
      expect(ProviderSyncRunDetailDtoSchema.parse(runRes.json())).toMatchObject({
        kind: 'EVENTS', trigger: 'ADMIN', sportLeagueId: synced.id, backgroundJobId: queued.id, status: 'COMPLETED',
      });
      expect(await prisma.sportEvent.count({ where: { sportLeagueId: synced.id, sportLeagueSeasonId: seasonId } })).toBe(2);

      const refusedRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/sport-leagues/${unsynced.id}/events-sync`,
        headers: rootAdmin.headers,
        payload: {},
      });
      expect(refusedRes.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(refusedRes.json()).error.code).toBe('SPORT_LEAGUE_NOT_SYNCED');
      const otherSeasonRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/sport-leagues/${synced.id}/events-sync`,
        headers: rootAdmin.headers,
        payload: { sportLeagueSeasonId: randomUUID() },
      });
      expect([otherSeasonRes.statusCode, zErrorEnvelope.parse(otherSeasonRes.json()).error.code]).toEqual([404, 'SPORT_LEAGUE_SEASON_NOT_FOUND']);
    } finally {
      const eventIds = (await prisma.sportEvent.findMany({ where: { sportLeagueId: { in: [synced.id, unsynced.id] } }, select: { id: true } }))
        .map((event) => event.id);
      await prisma.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
      await prisma.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
      await prisma.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
      await prisma.contestConfigTemplate.deleteMany({ where: { sportLeagueId: synced.id } });
      await deleteTestSportLeagues(prisma, [synced.id, unsynced.id]);
      await app.close();
    }
  });

  it('queueProviderRemap queues the league\'s re-map onto another provider league it is mapped to (202 REMAP_PROVIDER), and refuses its current one with 409 PROVIDER_REMAP_NOT_A_SWITCH and an unknown one with 404', async () => {
    const app = await buildIngestionApp(null);
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Provider Remap Contract User', isRootAdmin: true });
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
    const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.FOOTBALL), sportId: sport.id, name: `Remap Contract League ${randomUUID().slice(0, 8)}` } });
    await syncLeagueTo(prisma, league.id, 'nfl');
    const [current, next] = await Promise.all(['nfl', 'ncaaf'].map((code) => prisma.providerLeague.findFirstOrThrow({ where: { code, provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } })));
    await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: next.id } });
    const remap = (syncProviderLeagueId: string) => app.inject({ method: 'POST', url: `/api/v1/ingestion/sport-leagues/${league.id}/provider-remap`, headers: rootAdmin.headers, payload: { syncProviderLeagueId } });

    try {
      const queuedRes = await remap(next.id);
      const currentRes = await remap(current.id);
      const unknownRes = await remap(randomUUID());

      expect(queuedRes.statusCode).toBe(202);
      expect(ActivityJobResponseSchema.parse(queuedRes.json()).job).toMatchObject({ type: 'REMAP_PROVIDER', trigger: 'ADMIN', startedBy: { id: rootAdmin.user.id } });
      expect(currentRes.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(currentRes.json()).error.code).toBe('PROVIDER_REMAP_NOT_A_SWITCH');
      expect(unknownRes.statusCode).toBe(404);
      expect(zErrorEnvelope.parse(unknownRes.json()).error.code).toBe('PROVIDER_LEAGUE_NOT_FOUND');
    } finally {
      await prisma.backgroundJob.deleteMany({ where: { type: 'REMAP_PROVIDER', payload: { path: ['sportLeagueId'], equals: league.id } } });
      await prisma.providerSyncFinding.deleteMany({ where: { sportLeagueId: league.id } });
      await deleteTestSportLeagues(prisma, [league.id]);
      await app.close();
    }
  });

  // #1997: the Providers page's saves, against the shared app and the BALLDONTLIE row the migration seeds.
  describe('provider settings contract (#1997)', () => {
    it('updateProviderSettings saves a provider\'s settings and answers its row; updateProviderLeague saves a league\'s; each is refused as documented', async () => {
      const rootAdmin = await createTestUser({ displayName: 'Root Admin Provider Settings Contract User', isRootAdmin: true });
      const member = await createTestUser({ displayName: 'Member Provider Settings Contract User' });
      const prisma = getPrisma();
      const before = await prisma.provider.findUniqueOrThrow({ where: { code: 'BALLDONTLIE' }, include: { leagues: { where: { code: 'mlb' } } } });
      const [mlb] = before.leagues;
      const patch = (url: string, payload: Record<string, unknown>, headers = rootAdmin.headers) => getApp().inject({ method: 'PATCH', url, headers, payload });

      try {
        const listRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/providers', headers: rootAdmin.headers });
        expect(listRes.statusCode).toBe(200);
        const listed = ProviderListResponseSchema.parse(listRes.json()).providers.find((summary) => summary.settings.code === 'BALLDONTLIE');
        expect(listed?.settings).toMatchObject({ id: before.id, name: 'BALLDONTLIE', webhookSecretSet: true });
        expect(listed?.settings.leagues.map((league) => league.code)).toContain('mlb');
        // A Provider has no priority (#2073): neither its listed settings nor the page's ranges carry one.
        const listedBody = listRes.json<{ providers: Array<{ settings: Record<string, unknown> }>; settingRanges: Record<string, unknown> }>();
        expect(listedBody.providers.find((summary) => summary.settings['code'] === 'BALLDONTLIE')?.settings).not.toHaveProperty('priority');
        expect(listedBody.settingRanges).not.toHaveProperty('priority');

        const savedRes = await patch(`/api/v1/ingestion/provider-settings/${before.id}`, { connection: { requestsPerMinute: 600, webhookPollMinutes: 20 } });
        expect(savedRes.statusCode).toBe(200);
        expect(ProviderSettingsResponseSchema.parse(savedRes.json()).provider).toMatchObject({ code: 'BALLDONTLIE', syncStart: 'SCHEDULED', connection: { requestsPerMinute: 600, webhookPollMinutes: 20 }, webhookSecretSet: true });
        expect(savedRes.json<{ provider: Record<string, unknown> }>().provider).not.toHaveProperty('priority');

        const leagueRes = await patch(`/api/v1/ingestion/provider-settings/${before.id}/leagues/${mlb.id}`, { typicalGameMinutes: 200, quietAfterMinutes: 120 });
        expect(leagueRes.statusCode).toBe(200);
        expect(ProviderLeagueResponseSchema.parse(leagueRes.json()).league).toMatchObject({ id: mlb.id, code: 'mlb', typicalGameMinutes: 200, quietAfterMinutes: 120 });

        const refusals = await Promise.all([
          patch(`/api/v1/ingestion/provider-settings/${randomUUID()}`, { connection: { requestsPerMinute: 10 } }),
          patch(`/api/v1/ingestion/provider-settings/${before.id}/leagues/${randomUUID()}`, { typicalGameMinutes: 10 }),
          patch(`/api/v1/ingestion/provider-settings/${before.id}`, { connection: { requestsPerMinute: 0 } }),
          // The API key goes with every call, so the address must be https.
          patch(`/api/v1/ingestion/provider-settings/${before.id}`, { connection: { baseUrl: 'http://api.balldontlie.io' } }),
          patch(`/api/v1/ingestion/provider-settings/${before.id}`, { connection: { requestsPerMinute: 10 } }, member.headers),
        ]);
        expect(refusals.map((res) => res.statusCode)).toEqual([404, 404, 400, 400, 403]);
        for (const res of refusals) expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
        expect(refusals.slice(0, 2).map((res) => zErrorEnvelope.parse(res.json()).error.code)).toEqual(['PROVIDER_NOT_FOUND', 'PROVIDER_LEAGUE_NOT_FOUND']);
      } finally {
        // Put the seeded row back as it was, for every test after this one.
        await patch(`/api/v1/ingestion/provider-settings/${before.id}`, { connection: { baseUrl: before.baseUrl, requestsPerMinute: before.requestsPerMinute, webhookPollMinutes: before.webhookPollMinutes } });
        await patch(`/api/v1/ingestion/provider-settings/${before.id}/leagues/${mlb.id}`, { typicalGameMinutes: mlb.typicalGameMinutes, quietAfterMinutes: mlb.quietAfterMinutes });
      }
    });
  });

  it('deleteTestSlot in a synced league answers 204 for a test slot and 422 SEASON_SLOT_NOT_TEST for a synced one', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Synced Participants Contract User', isRootAdmin: true });
    const { id: leagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Synced Contract Tour ${randomUUID()}` });
    try {
      await syncLeagueTo(prisma, leagueId, 'pga');
      const slotId = await testSlotId(prisma, leagueId, new Date('2086-05-01T12:00:00.000Z'));
      const syncedSlotId = await testSlotId(prisma, leagueId, new Date('2086-06-01T12:00:00.000Z'));
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: syncedSlotId }, data: { isTestData: false, label: null } });
      const deleteSlot = (id: string) => getApp().inject({
        method: 'DELETE', url: `/api/v1/sport-leagues/${leagueId}/test-slots/${id}`, headers: withoutJsonBodyHeaders(rootAdmin.headers),
      });

      const deletedRes = await deleteSlot(slotId);
      const refusedRes = await deleteSlot(syncedSlotId);

      expect(deletedRes.statusCode).toBe(204);
      expect(deletedRes.body).toBe('');
      expect(refusedRes.statusCode).toBe(422);
      expect(zErrorEnvelope.parse(refusedRes.json()).error.code).toBe('SEASON_SLOT_NOT_TEST');
    } finally {
      await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: leagueId } });
      await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: leagueId } });
      await deleteTestSportLeagues(prisma, [leagueId]);
    }
  });

  it('retryActivityJob runs a FAILED job again (200, QUEUED, no longer retryable) and refuses a job not FAILED with 409, an unknown job with 404 and a non-root-admin with 403', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Retry Contract User', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Retry Contract Member' });
    const failed = await prisma.backgroundJob.create({ data: { type: 'RECHECK_REMINDERS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { of: 'ALL_CONTESTS' }, status: 'FAILED', attempts: 4, lastError: 'connection lost', completedAt: new Date() } });
    const succeeded = await prisma.backgroundJob.create({ data: { type: 'RECHECK_REMINDERS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { of: 'ALL_CONTESTS' }, status: 'SUCCEEDED', completedAt: new Date() } });
    const retry = (jobId: string, user = rootAdmin) => getApp().inject({
      method: 'POST', url: `/api/v1/activity/jobs/${jobId}/retry`, headers: withoutJsonBodyHeaders(user.headers), remoteAddress: '10.0.2.1',
    });

    try {
      const forbidden = await retry(failed.id, member);
      expect(forbidden.statusCode).toBe(403);
      expect(zErrorEnvelope.safeParse(forbidden.json()).success).toBe(true);

      const retried = await retry(failed.id);
      expect(retried.statusCode).toBe(200);
      const parsed = zActivityJobRetryResponse.safeParse(retried.json());
      expect(parsed.success).toBe(true);
      expect(parsed.data?.job).toMatchObject({ id: failed.id, status: 'QUEUED', canRetry: false });
      expect(parsed.data?.consequence).toEqual({ runs: 'WHOLE_JOB' });

      const notFailed = await retry(succeeded.id);
      expect(notFailed.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(notFailed.json()).error.code).toBe('ACTIVITY_JOB_NOT_FAILED');

      const missing = await retry('00000000-0000-4000-8000-000000000000');
      expect(missing.statusCode).toBe(404);
      expect(zErrorEnvelope.parse(missing.json()).error.code).toBe('ACTIVITY_JOB_NOT_FOUND');
    } finally {
      await prisma.backgroundJob.deleteMany({ where: { id: { in: [failed.id, succeeded.id] } } });
    }
  });

  it('getActivityJob, listActivityJobItemsNotDone and listActivityJobItemsDone answer one job with its items (200), and retryActivityJobItem runs one failed item again (200), refusing one not failed with 409; each answers an unknown job or item with 404 and a non-root-admin with 403 (#4495)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Job Items Contract User', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Job Items Contract Member' });
    const completedAt = new Date();
    const contestId = randomUUID();
    const job = await prisma.backgroundJob.create({
      data: {
        type: 'SETTLE_SLOT_CONTESTS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { seasonSlotId: randomUUID(), settleAt: completedAt.toISOString() },
        status: 'COMPLETED_WITH_ITEM_ERRORS', step: 'CLOSE', itemCount: 2, itemErrorCount: 1, attempts: 1, changedCount: 1, completedAt,
        items: { create: [
          { subjectKind: 'CONTEST', subjectId: randomUUID(), name: 'Alpha pool', status: 'SUCCEEDED', attempts: 1, changedCount: 1, completedAt },
          { subjectKind: 'CONTEST', subjectId: contestId, name: 'Bravo pool', status: 'FAILED', attempts: 4, errorType: 'OTHER', lastError: 'connection lost', completedAt },
        ] },
      },
      include: { items: { orderBy: { name: 'asc' } } },
    });
    const [doneItem, failedItem] = job.items.map((item) => item.id);
    const call = (method: 'GET' | 'POST', path: string, user = rootAdmin) => getApp().inject({ method, url: `/api/v1/activity/jobs/${path}`, headers: withoutJsonBodyHeaders(user.headers), remoteAddress: '10.0.2.3' });
    const refusal = (res: Awaited<ReturnType<typeof call>>) => [res.statusCode, zErrorEnvelope.parse(res.json()).error.code];
    const unknown = randomUUID();

    try {
      for (const [method, path] of [['GET', job.id], ['GET', `${job.id}/items/not-done`], ['GET', `${job.id}/items/done`], ['POST', `${job.id}/items/${failedItem}/retry`]] as const) {
        expect((await call(method, path, member)).statusCode).toBe(403);
      }

      const opened = await call('GET', job.id);
      expect(opened.statusCode).toBe(200);
      expect(zActivityJobDetailResponse.parse(opened.json()).job).toMatchObject({ id: job.id, items: { queued: 0, running: 0, done: 1, failed: 1 }, retryConsequence: { runs: 'FAILED_ITEMS', itemsToRun: 1, itemsDone: 1 } });

      const notDone = await call('GET', `${job.id}/items/not-done`);
      expect(notDone.statusCode).toBe(200);
      expect(ActivityJobItemListResponseSchema.parse(notDone.json()).items).toEqual([expect.objectContaining({ id: failedItem, subjectKind: 'CONTEST', subjectId: contestId, code: null, name: 'Bravo pool', status: 'FAILED', lastError: 'connection lost', canRetry: true })]);
      const done = await call('GET', `${job.id}/items/done`);
      expect(ActivityJobItemListResponseSchema.parse(done.json()).items.map((item) => [item.id, item.changedCount, item.canRetry])).toEqual([[doneItem, 1, false]]);

      expect(refusal(await call('GET', unknown))).toEqual([404, 'ACTIVITY_JOB_NOT_FOUND']);
      for (const which of ['not-done', 'done']) expect(refusal(await call('GET', `${unknown}/items/${which}`))).toEqual([404, 'ACTIVITY_JOB_NOT_FOUND']);
      expect(refusal(await call('POST', `${job.id}/items/${doneItem}/retry`))).toEqual([409, 'ACTIVITY_JOB_ITEM_NOT_FAILED']);
      expect(refusal(await call('POST', `${job.id}/items/${unknown}/retry`))).toEqual([404, 'ACTIVITY_JOB_ITEM_NOT_FOUND']);

      await holdingBackgroundJobs(async () => {
        const retried = await call('POST', `${job.id}/items/${failedItem}/retry`);
        expect(retried.statusCode).toBe(200);
        expect(zActivityJobRetryResponse.parse(retried.json())).toMatchObject({ job: { id: job.id, status: 'RUNNING', canRetry: false }, consequence: { runs: 'FAILED_ITEMS', itemsToRun: 1, itemsDone: 1 } });
        await prisma.backgroundJob.delete({ where: { id: job.id } });
      });
    } finally {
      await prisma.backgroundJob.deleteMany({ where: { id: job.id } });
    }
  });

  it('closeActivityJob closes a FAILED job (200, CLOSED, closedAt set, no longer retryable or closable) and refuses a job not FAILED with 409, an unknown job with 404 and a non-root-admin with 403 (#3309)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Close Contract User', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Close Contract Member' });
    const failed = await prisma.backgroundJob.create({ data: { type: 'RECHECK_REMINDERS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { of: 'ALL_CONTESTS' }, status: 'FAILED', attempts: 4, lastError: 'connection lost', completedAt: new Date() } });
    const succeeded = await prisma.backgroundJob.create({ data: { type: 'RECHECK_REMINDERS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { of: 'ALL_CONTESTS' }, status: 'SUCCEEDED', completedAt: new Date() } });
    const close = (jobId: string, user = rootAdmin) => getApp().inject({
      method: 'POST', url: `/api/v1/activity/jobs/${jobId}/close`, headers: withoutJsonBodyHeaders(user.headers), remoteAddress: '10.0.2.2',
    });

    try {
      const forbidden = await close(failed.id, member);
      expect(forbidden.statusCode).toBe(403);
      expect(zErrorEnvelope.safeParse(forbidden.json()).success).toBe(true);

      const closed = await close(failed.id);
      expect(closed.statusCode).toBe(200);
      const parsed = ActivityJobResponseSchema.safeParse(closed.json());
      expect(parsed.success).toBe(true);
      expect(parsed.data?.job).toMatchObject({ id: failed.id, status: 'CLOSED', canRetry: false, canClose: false, closedAt: expect.any(String) });

      const notFailed = await close(succeeded.id);
      expect(notFailed.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(notFailed.json()).error.code).toBe('ACTIVITY_JOB_NOT_FAILED');

      const missing = await close('00000000-0000-4000-8000-000000000000');
      expect(missing.statusCode).toBe(404);
      expect(zErrorEnvelope.parse(missing.json()).error.code).toBe('ACTIVITY_JOB_NOT_FOUND');
    } finally {
      await prisma.backgroundJob.deleteMany({ where: { id: { in: [failed.id, succeeded.id] } } });
    }
  });

  it('listFindings answers every Findings row (200): a sync finding and an open failed job that needs a root admin, the job with Retry and Close; a non-root-admin is refused with 403 (#3309)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Root Admin Findings Contract User', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Findings Contract Member' });
    const failed = await prisma.backgroundJob.create({ data: { type: 'RECHECK_REMINDERS', trigger: 'SYSTEM', startedAs: 'FOLLOW_UP', payload: { of: 'ALL_CONTESTS' }, status: 'FAILED', attempts: 4, lastError: 'connection lost', completedAt: new Date() } });
    const list = (user = rootAdmin) => getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: withoutJsonBodyHeaders(user.headers) });

    try {
      expect((await list(member)).statusCode).toBe(403);

      const listed = await list();
      expect(listed.statusCode).toBe(200);
      const parsed = zFindingsListResponse.safeParse(listed.json());
      expect(parsed.success).toBe(true);
      expect(parsed.data?.rows.find((row) => row.failedJob?.id === failed.id)).toMatchObject({ source: 'FAILED_JOB', severity: 'ERROR', needsAction: true, finding: null, failedJob: { canRetry: true, canClose: true } });
    } finally {
      await prisma.backgroundJob.deleteMany({ where: { id: failed.id } });
    }
  });
  it('getNextSportLeagueSeasonProposal (200) and createSportLeagueSeason (201) answer their DTOs; a Season not after the latest is 422 SEASON_NOT_AFTER_LATEST (#1995)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Next Season Contract User', isRootAdmin: true });
    const { id: leagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season Contract Tour ${randomUUID()}`, championshipYear: 2086 });
    try {
      const sportLeagueProviderMappingId = await syncLeagueTo(prisma, leagueId, 'pga');
      await syncSeasonsTo(prisma, leagueId, sportLeagueProviderMappingId, [2087, 2088]);

      const proposalRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/seasons/next-proposal`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
      expect(proposalRes.statusCode).toBe(200);
      const proposal = proposalRes.json<NextSportLeagueSeasonProposalResponse>();
      expect(proposal).toMatchObject({ previousName: '2088', previousProviderSeasonId: '2088', championshipYear: 2089 });

      const body = { name: '2089', championshipYear: 2089, startsAt: proposal.startsAt, endsAt: proposal.endsAt, providerSeasonId: '2089' };
      const createdRes = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${leagueId}/seasons`, headers: rootAdmin.headers, payload: body });
      expect(createdRes.statusCode).toBe(201);
      expect(createdRes.json<CreatedSportLeagueSeasonResponse>()).toEqual({ sportLeagueSeasonId: expect.any(String) });

      const againRes = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${leagueId}/seasons`, headers: rootAdmin.headers, payload: body });
      expect(againRes.statusCode).toBe(422);
      expect(zErrorEnvelope.parse(againRes.json()).error.code).toBe('SEASON_NOT_AFTER_LATEST');
    } finally {
      await deleteTestSportLeagues(prisma, [leagueId]);
    }
  });

  it('addSportLeagueSeasonProviderId (201) answers its DTO and listSportLeagueSeasons lists the id with its provider league; an unmapped provider league is 404 PROVIDER_LEAGUE_NOT_FOUND and a Season not of the league 404 SPORT_LEAGUE_SEASON_NOT_FOUND (#2596)', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Season Provider Id Contract User', isRootAdmin: true });
    const { id: leagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Season Provider Id Contract Tour ${randomUUID()}`, championshipYear: 2086 });
    try {
      const sportLeagueProviderMappingId = await syncLeagueTo(prisma, leagueId, 'pga');
      const [seasonId] = await syncSeasonsTo(prisma, leagueId, sportLeagueProviderMappingId, [2087]);
      const [other, unmapped] = await prisma.providerLeague.findMany({ where: { code: { not: 'pga' } }, select: { id: true }, orderBy: { code: 'asc' }, take: 2 });
      await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: leagueId, providerLeagueId: other.id } });
      const url = `/api/v1/sport-leagues/${leagueId}/seasons/${seasonId}/provider-ids`;

      const addedRes = await getApp().inject({ method: 'POST', url, headers: rootAdmin.headers, payload: { providerLeagueId: other.id, providerSeasonId: '2087' } });
      expect(addedRes.statusCode).toBe(201);
      expect(addedRes.json<AddedSportLeagueSeasonProviderIdResponse>()).toEqual({ sportLeagueSeasonProviderMappingId: expect.any(String) });
      const listRes = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${leagueId}/seasons`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
      expect(listRes.json<SportLeagueSeasonListResponse>().seasons[0].providerMappings.map((mapping) => mapping.providerLeagueId).sort())
        .toEqual([other.id, (await prisma.providerLeague.findFirstOrThrow({ where: { code: 'pga' }, select: { id: true } })).id].sort());

      const unmappedRes = await getApp().inject({ method: 'POST', url, headers: rootAdmin.headers, payload: { providerLeagueId: unmapped.id, providerSeasonId: '2087' } });
      expect(unmappedRes.statusCode).toBe(404);
      expect(zErrorEnvelope.parse(unmappedRes.json()).error.code).toBe('PROVIDER_LEAGUE_NOT_FOUND');
      const noSeasonRes = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${leagueId}/seasons/${randomUUID()}/provider-ids`, headers: rootAdmin.headers, payload: { providerLeagueId: other.id, providerSeasonId: '2088' } });
      expect([noSeasonRes.statusCode, zErrorEnvelope.parse(noSeasonRes.json()).error.code]).toEqual([404, 'SPORT_LEAGUE_SEASON_NOT_FOUND']);
    } finally {
      await deleteTestSportLeagues(prisma, [leagueId]);
    }
  });
});

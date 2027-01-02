/**
 * Integration test helpers — provides a configured Fastify app with real Prisma + Postgres.
 *
 * Usage:
 *   import { getApp, getPrisma, createTestUser, authenticatedHeaders } from '../helpers';
 *
 *   const app = getApp();
 *   const prisma = getPrisma();
 *
 *   const { user, headers } = await createTestUser();
 *   const res = await app.inject({ method: 'GET', url: '/api/v1/leagues', headers });
 */

import { seasonCupDefinition } from '../support/season-cup-definition';
import { COVERING_TEMPLATE_KEY } from '../support/sync-slots';
import { unexercised } from '../support/unexercised';
import { SYNCED_SLOT_KEY_PREFIX } from '../support/test-slots';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, type Prisma } from '@prisma/client';
import { separateRelationLoads } from '../../packages/core-api/src/core/relation-load-strategy';
import { unitOfWork, unitOfWorkClient, type AppDatabase } from '../../packages/core-api/src/core/unit-of-work';
import { PrismaUnitOfWork } from '../../packages/core-api/src/adapters/prisma-unit-of-work';
import { GamePlayerScoreService } from '../../packages/core-api/src/modules/player-scores/game-player-score-service';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import { startSmtpSinkServer, type CapturedMail, type SmtpSinkServer } from '../support/smtp-sink';
import { RecordingCdnInvalidator } from '../support/recording-cdn-invalidator';
import { statementLog } from './statement-log';
import { describeUnindexedScans, indexCheck } from './index-check';
import { disconnectPlanPrisma } from './index-plan-database';

// Plugins and modules from core-api
import { SignInRateLimit } from '../../packages/core-api/src/modules/auth/sign-in-rate-limit';
// #218 — the squad-owner invitation ACCEPT route lives here. It was missing from this harness,
// so no integration test could exercise the only flow that produces a squad co-owner.
import type { ContestEntryPickService } from '../../packages/core-api/src/modules/contest-entry-picks';
import { composeApp } from '../../packages/core-api/src/composition/app';
import { buildOwners, type Owners } from '../../packages/core-api/src/composition/owners';
import { buildAdminOverrideOffers,
  buildAccountServices,
  buildBackgroundJobQueue,
  buildChampionshipService,
  buildContestEntryPickService,
  buildEventSyncJobs,
  buildLockTimeService,
  buildParticipantService,
  buildPredictionService,
  buildProviderDocumentService,
  buildProviderSettingsService,
  buildProviderSyncFindingService,
  buildProviderSyncRunLedger,
  buildSeasonCompetitionStatusService,
  buildSeasonSlotGamesService,
  buildUnplacedGamesRead,
  buildSeasonSlotWindowService,
  buildSelectionService,
  buildSlotResettleService,
  buildSlotStatusService,
  buildAdminSlotStatusService,
  buildSportEventTierService,
  buildSportLeaguePageService,
  buildSquaresService,
  modulePorts,
} from '../../packages/core-api/src/composition/services';
import { taskRolePlan } from '../../packages/core-api/src/core/task-role';
import { PostgresJobLock } from '../../packages/core-api/src/core/job-lock';
import { countingQueries } from '../../packages/core-api/src/core/request-query-usage';
import { LeagueMembershipCache } from '../../packages/core-api/src/core/league-membership-cache';
import { createEventPageService } from '../../packages/core-api/src/modules/event-pages/wiring';
import type { EventPageService } from '../../packages/core-api/src/modules/event-pages/service';
import { createContestOpeningReader, createNoticeOfferingsReader } from '../../packages/core-api/src/modules/contest-management/wiring';
import { INGESTION_SCHEDULE_SETTINGS } from '../../packages/core-api/src/modules/platform/ingestion-config-service';
import type { EmailConfig, IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { type AppSettingsService } from '../../packages/core-api/src/modules/platform/app-settings-service';
import { type PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import {
  createEmailOutbox,
  EMAIL_SETTINGS,
  SnsMessageVerifier,
  type EmailSender,
  type EmailService,
} from '../../packages/core-api/src/modules/email';
import { visitSubscribeUrl } from '../../packages/core-api/src/modules/email/sns-requests';
import type { FinalBoxScoreWaitTuning } from '../../packages/core-api/src/modules/ingestion/stats/final-box-score-wait';
import { emailServiceInto } from '../support/email-service';
import { snsSigner, TEST_TOPIC_ARN } from '../support/sns-messages';
import { JobSchedule, JobStartedAs, ProviderCode, SeasonCompetitionStatus, seasonPhaseStatusOf, type Sport } from '@poolmaster/shared/domain';
import { createContestNotices } from '../../packages/core-api/src/modules/notifications/wiring';
import { createDueNotificationSweeps, createEntryReceipts, createSlotResettleNotices, DueNotificationKind, type DueNotifications } from '../../packages/core-api/src/modules/notifications';
import { jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaJobHandler, viaAdmin, type AsyncTestEntryPoint, viaMemberRequest, viaSweep } from '../support/in-memory-background-jobs';
import { createEventGamesReader, createEventLifecycleService, createSlotTiebreakerReader } from '../../packages/core-api/src/modules/events/wiring';
import type { EventGamesReader } from '../../packages/core-api/src/modules/events/event-games-reader';
import type { EventLifecycleService } from '../../packages/core-api/src/modules/events/event-lifecycle-service';
import type { SportEventServices } from '../../packages/core-api/src/modules/events/wiring';
import type { SportDataProviderLookup } from '../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { type DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import { testDomainEvents } from '../support/domain-events';
import { fakeLogger } from '../support/fake-logger';
import { integrationPlanEntitlements } from './plan-entitlements';
import { createContestService, createContestSettlementService } from '../../packages/core-api/src/modules/contests/wiring';
import { type EventSyncJobs } from '../../packages/core-api/src/modules/ingestion/event-sync-jobs';
import { submittedSyncRunIdsOf } from '../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { EventFeedSync, type IngestionCallbacks } from '../../packages/core-api/src/modules/ingestion/core';
import { FetchingJobRunMarks, type ProviderSyncRunLedger } from '../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { ProviderRegistry } from '../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { ProviderWebhookSwitch } from '../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { providerLookupOf } from '../../packages/core-api/src/modules/ingestion/provider-lookup';
import {
  type BackgroundJobQueue,
  BackgroundJobRunner,
  type BackgroundJobHandlers,
} from '../../packages/core-api/src/modules/background-jobs';
import { JobItemQueues, type JobItemAnswer, type JobItemEnd } from '../../packages/core-api/src/modules/background-jobs/job-with-items';
import type { ChampionshipService } from '../../packages/core-api/src/modules/championship/service';
import { type SportEventTierService } from '../../packages/core-api/src/modules/events/sport-event-tier-service';
import { writePlayerFieldRows } from '../../packages/core-api/src/modules/ingestion/persistence/player-field-rows';
import { type SelectionService } from '../../packages/core-api/src/modules/selections/service';
import { type PredictionService } from '../../packages/core-api/src/modules/selections/prediction-service';
import { type SquaresService } from '../../packages/core-api/src/modules/selections/squares-service';
import type { FastifyBaseLogger } from 'fastify';
import type { JobRunnerDelivery, ProviderSettingsRepository, SportEventRepository, UserRepository, SportEventReleaseFacts } from '@poolmaster/shared/db';
import type { ContestService } from '../../packages/core-api/src/modules/contests/service';
import { type ParticipantService as AppParticipantService } from '../../packages/core-api/src/modules/participants/service';
import { ProviderSeasonScheduleReader } from '../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { createSportEventServices } from '../../packages/core-api/src/modules/events/wiring';
import { ProviderIdentityMappingService } from '../../packages/core-api/src/modules/ingestion/provider-identity-mapping-service';
import { type ProviderSyncFindingService } from '../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { IngestionPersistence } from '../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { EventDetailWrite } from '../../packages/core-api/src/modules/ingestion/persistence/event-detail-write';
import type { ProviderGameSlateService } from '../../packages/core-api/src/modules/events/provider-game-slate';
import { type SlotResettleService } from '../../packages/core-api/src/modules/events/slot-resettle-service';
import type { ContestSettlementService } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import { type SlotStatusService } from '../../packages/core-api/src/modules/events/slot-status-service';
import { type AdminSlotStatusService } from '../../packages/core-api/src/modules/events/admin-slot-status-service';
import { type SeasonCompetitionStatusService } from '../../packages/core-api/src/modules/events/season-competition-status-service';
import { type LockTimeService } from '../../packages/core-api/src/modules/events/lock-time-service';
import { EventDerivations, EventResults } from '../../packages/core-api/src/modules/events/event-derivations';
import { SeasonSlotDatesService, type SeasonSlotDatesServiceDeps } from '../../packages/core-api/src/modules/events/season-slot-dates-service';
import { SlotTiebreakerService } from '../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { NO_SETTLE_JOBS } from '../support/event-settlement';
import { bareTestFastify } from '../support/test-fastify';
import { endOfAnswer } from '../support/job-answers';
import type { AnyBackgroundJobOutcome, BackgroundJobAnswer, BackgroundJobEnd } from '../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { releaseSeasonChampions, reopenEveryChampionshipYear } from '../support/teardown-writes';
import { deleteMatchesAndOverrides } from '../support/override-held-deletes';
import { setFirstRootAdminSignIn } from '../support/first-root-admin-sign-in';
import { EventReleaseFactsReader } from '../../packages/core-api/src/modules/events/event-release-facts-reader';
import { OWN_TEAM_SET } from '../../packages/core-api/src/modules/events/event-set-slot-reader';
import type { CompetitionFormat } from '@poolmaster/shared/domain';
import type { SystemConfig } from '../../packages/core-api/src/core/config';
import { backgroundJobTypeDefinitions } from '../support/background-job-type-definitions';
import { scheduleDoorOf } from '../support/job-schedule-doors';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK, TEST_JOB_RUNNER_TUNING, TEST_TUNING, TEST_DATABASE_CREDENTIAL, TEST_JWT_CREDENTIAL, TEST_JWT_SECRET, testSystemConfig, TEST_SIGN_IN_LIMITS, TEST_BOX_SCORE_WAIT, TEST_EMAIL_TUNING, type SystemConfigOverrides, type TestMailServer } from '../support/system-config';
import { unitOfWorkLimits } from '../../packages/core-api/src/composition/unit-of-work-limits';

const JWT_SECRET = TEST_JWT_SECRET;
const INTEGRATION_TEST_EMAIL_DOMAIN = '@integration.test';

/** Lets a test boot the real app on a platform with no root admin (#3293); the clean-up removes the admin it makes. */
export function setIntegrationFirstRootAdminSignIn(suite: string): void {
  setFirstRootAdminSignIn(suite, INTEGRATION_TEST_EMAIL_DOMAIN);
}

/**
 * League codes that integration tests insert DIRECTLY with `prisma.league.create`, giving
 * them no membership and therefore no link to a test user.
 *
 * Needed since #202 dropped `League.createdBy`. The league sweep below used to find these
 * through `createdBy: { in: userIds }`; the membership arm that remains cannot, because
 * these leagues have no members. Left uncleaned they leak between runs and the next run
 * fails on the unique `league_code` — which only reproduces on a second run against a
 * database that was not reset, so it is easy to miss.
 *
 * Prefer cleaning up in the suite that creates the league (see
 * identity-repositories.integration.ts, which deletes by code prefix in `afterAll`). This
 * list is the safety net for the suites that do not.
 */
const INTEGRATION_TEST_LEAGUE_CODE_PREFIXES = [
  'ADMINLIFE',
  'ADMINTEAM',
  'CLN68',
  'MISSING',
  'IDREPO',
  'ULIFE',
] as const;

let app: FastifyInstance;
let prisma: PrismaClient;
/** The app's own client: the statements it sends are the ones the index check plans (#1243). */
let appPrisma: AppDatabase;
/** The system config the suite's app and owners run on: the defaults, with what `setupIntegrationTests` was given over them. */
let systemConfig: SystemConfig = testSystemConfig();
let integrationSmtpServer: SmtpSinkServer | undefined;
let emailSender: EmailSender | undefined;
/** The providers the shared app's ingestion, participant and event routes read; empty until a test registers one. */
const providerRegistry = new ProviderRegistry();
/** The shared app's settings cache; `cleanupTestData` refreshes it so deleted rows are not served. */
let appSettings: AppSettingsService | undefined;
/** Stands in for CloudFront: what each admin save asked the CDN to clear (#1181). */
const cdn = new RecordingCdnInvalidator();
// The SES events route believes messages signed by this key, from TEST_TOPIC_ARN (#844 slice 4).
const integrationSns = snsSigner();
const confirmedSnsSubscriptions: string[] = [];
/** The shared app's job runner, and whether a test holds its jobs back. */
let backgroundJobRunner: BackgroundJobRunner | undefined;
let everyJobRunner: BackgroundJobRunner | undefined;
let backgroundJobsHeld = false;

/**
 * A job queue over the real job table, and the runner it wakes, as index.ts wires them but with
 * no poll timer: a queued job wakes the runner. `runWith` binds the handlers, which usually need
 * the service the queue was handed to.
 */
/** Every adapter, as the app's composition root builds them, over the test client. */
/** The test process's one league membership cache, as index.ts builds the app's: the test app and every adapter a test builds share it. */
export const leagueMembershipCache = new LeagueMembershipCache(TEST_TUNING.cache.liveMs, () => new Date());

/** Which actions an override offers now (#3349), over the test database: what a hand-built findings service is given. */
export function integrationOverrideOffers(prisma: AppDatabase = getAppPrisma()) {
  return buildAdminOverrideOffers(integrationAdapters(prisma), () => new Date());
}

/** Each kind of data that has its one owner (#3975), over the test database, as index.ts builds them. */
export function integrationOwners(prisma: AppDatabase = getAppPrisma()): Owners {
  return buildOwners(prisma, { tuning: systemConfig.tuning, leagueMembershipCache });
}

/** A Sport row's id, as a service asks its owner for it before a write that names it. */
export async function sportIdOf(sport: Sport): Promise<string> {
  return (await getPrisma().sport.findUniqueOrThrow({ where: { sport }, select: { id: true } })).id;
}

/** The identity mapping action (#3282) over the test database, each owner's rows through its own port, as the composition root builds it. */
export function integrationIdentityMappings(findings: ProviderSyncFindingService = integrationSyncFindings(getAppPrisma())): ProviderIdentityMappingService {
  const ports = integrationAdapters();
  return new ProviderIdentityMappingService({
    mappings: ports.providerDefinitionMappings,
    sportLeagues: ports.sportLeagueSyncs,
    seasons: ports.sportLeagueSeasons,
    sportEvents: ports.sportEvents,
    games: ports.sportEventRoundMatchGames,
    participants: ports.participantProviderMappings,
    findings,
    kindDefinitions: ports.syncFindingKindDefinitions,
  });
}

/** The one writer of Season slots' dates, over the client. */
export function integrationSeasonSlotDates(prisma: AppDatabase, domainEvents: SeasonSlotDatesServiceDeps['domainEvents'], overrides: SeasonSlotDatesServiceDeps['overrides'] = integrationAdapters(prisma).adminOverrides): SeasonSlotDatesService {
  const { sportLeagueSeasons, slotPlays, slotPlayWriter, bracketSeats } = integrationAdapters(prisma);
  return new SeasonSlotDatesService({ seasons: sportLeagueSeasons, slotPlays, slotPlayWriter, bracketSeats, domainEvents, overrides, findings: integrationSyncFindings(prisma), now: () => new Date() });
}

/** The stored Seasons' schedules read from the providers, over the client. */
export function integrationSeasonSchedule(prisma: AppDatabase, registry?: ConstructorParameters<typeof ProviderSeasonScheduleReader>[1]): ProviderSeasonScheduleReader {
  const { sportLeagueSyncs, providerDefinitionMappings, sportLeagueSeasons } = integrationAdapters(prisma);
  return new ProviderSeasonScheduleReader({ syncs: sportLeagueSyncs, definitionMappings: providerDefinitionMappings, seasons: sportLeagueSeasons }, registry);
}

/**
 * What a module factory is handed over the test database, as the composition root hands it
 * (`modulePorts`): the ports with no owner builder yet, and the owners' named readers and writers.
 */
export function integrationAdapters(prisma: AppDatabase = getAppPrisma()) {
  return modulePorts(integrationOwners(prisma));
}

/**
 * Runs `work` as a write route runs its handler: in one unit of work, which commits when `work`
 * returns and rolls back when it throws. A test that calls a service directly wraps the call in
 * this wherever the service's writes must land together or its row locks must hold, because a
 * service opens no transaction of its own (#3004): its caller's unit of work is the transaction.
 */
export function asWriteRoute<Result>(work: () => Promise<Result>, prisma: AppDatabase = getAppPrisma()): Promise<Result> {
  return unitOfWork(prisma, work, ROUTE_UNIT_OF_WORK);
}

/**
 * `repo` with each named method run as a write route runs it, in a unit of work of its own (#3024):
 * for a repository test or contract world that calls a method taking a row lock, which holds only
 * inside a unit of work.
 */
export function eachCallAsWriteRoute<Repo extends object>(repo: Repo, methods: readonly (keyof Repo & string)[]): Repo {
  const wrapped = new Set<string>(methods);
  return new Proxy(repo, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property !== 'string' || !wrapped.has(property) || typeof value !== 'function') return value;
      return (...args: unknown[]) => asWriteRoute(async () => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args));
    },
  });
}

/**
 * Runs `work` as the job runner runs a handler, in one unit of work (#3005): its writes land
 * together and its row locks hold until the end.
 */
export function asJobUnit<Result>(work: () => Promise<Result>, prisma: AppDatabase = getAppPrisma()): Promise<Result> {
  return unitOfWork(prisma, work, JOB_UNIT_OF_WORK);
}

/** The methods of a service that answer a promise: the ones a route awaits. */
type AsyncMethodsOf<Service> = {
  [Name in keyof Service as Service[Name] extends (...args: never[]) => Promise<unknown> ? Name : never]: Service[Name];
};

/**
 * `service` as write routes call it: every method call is one unit of work (`asWriteRoute`). Only
 * the methods that answer a promise are offered; a test calls any other on the service itself.
 */
export function asWriteRouteCalls<Service extends object>(service: Service, prisma: AppDatabase = getAppPrisma()): AsyncMethodsOf<Service> {
  return new Proxy(service, {
    get(target, name): unknown {
      const method: unknown = Reflect.get(target, name, target);
      if (typeof method !== 'function') return method;
      return (...args: unknown[]) => asWriteRoute(async () => Reflect.apply(method, target, args) as unknown, prisma);
    },
  });
}

/**
 * The job delivery port (#4552) as the runner gives it to a test that calls it directly: every
 * call a unit of work of its own, its items' delivery port too.
 */
export function jobDeliveryCalls(prisma: AppDatabase = getAppPrisma()): JobRunnerDelivery {
  const delivery = integrationOwners(prisma).jobQueue.jobDelivery;
  const items = asWriteRouteCalls(delivery.items, prisma);
  return new Proxy(delivery, {
    get(target, name): unknown {
      if (name === 'items') return items;
      const method: unknown = Reflect.get(target, name, target);
      if (typeof method !== 'function') return method;
      return (...args: unknown[]) => asWriteRoute(async () => Reflect.apply(method, target, args) as unknown, prisma);
    },
  });
}

/** What `integrationAccountServices` takes from the test: where email goes, and any clock it sets. */
export interface IntegrationAccountWiring {
  email: EmailService;
  appBaseUrl: string;
  now: () => Date;
  /** The email-change undo service's own clock, for a test that moves only the undo's time. */
  undoNow: () => Date;
  users: UserRepository;
  logger: FastifyBaseLogger;
}

/** The sign-in, password reset, email-change undo and user services, as index.ts builds them (#3004). */
export function integrationAccountServices(prisma: AppDatabase, wiring: Pick<IntegrationAccountWiring, 'email' | 'appBaseUrl'> & Partial<IntegrationAccountWiring>) {
  const adapters = integrationAdapters(prisma);
  const now = wiring.now ?? (() => new Date());
  return buildAccountServices(
    { ...adapters, users: wiring.users ?? adapters.users },
    { now, undoNow: wiring.undoNow ?? now, email: wiring.email, appBaseUrl: wiring.appBaseUrl, jwtSecret: TEST_JWT_CREDENTIAL, tuning: TEST_TUNING, ...(wiring.logger && { logger: wiring.logger }) },
  );
}

/** The app's one tier service, as index.ts builds it (#3004). */
export function integrationTiers(prisma: AppDatabase = getAppPrisma(), now: () => Date = () => new Date()): SportEventTierService {
  return buildSportEventTierService(integrationAdapters(prisma), { now });
}

/** What a selection-family service is built with in a test: the app's one map and, for receipts, the outbox. */
export interface IntegrationSelectionWiring {
  domainEvents: DomainEvents;
  planEntitlements?: PlanEntitlementsService;
  email?: EmailService;
  appBaseUrl?: string;
  logger?: FastifyBaseLogger;
}

/** The app's one contest service, as index.ts builds it (#3004): receipts only when the outbox is given. */
export function integrationContestService(prisma: AppDatabase = getAppPrisma(), wiring: Omit<IntegrationSelectionWiring, 'domainEvents'> = {}): ContestService {
  return createContestService(integrationAdapters(prisma), wiring.logger ?? fakeLogger(), {
    planEntitlements: wiring.planEntitlements ?? integrationPlanEntitlements(prisma),
    tiers: integrationTiers(prisma),
    cache: systemConfig.tuning.cache,
    ...(wiring.email && { email: wiring.email }),
    ...(wiring.appBaseUrl !== undefined && { appBaseUrl: wiring.appBaseUrl }),
  });
}

const integrationEntryReceipts = (prisma: AppDatabase, wiring: IntegrationSelectionWiring) => (wiring.email
  ? createEntryReceipts(integrationAdapters(prisma), { email: wiring.email, appBaseUrl: wiring.appBaseUrl ?? systemConfig.deployment.appBaseUrl, ...(wiring.logger && { logger: wiring.logger }) })
  : undefined);

/** The one pick write path as write routes and jobs call it: each call is one unit of work. */
export function integrationPickWrites(prisma: AppDatabase = getAppPrisma()): AsyncMethodsOf<ContestEntryPickService> {
  return asWriteRouteCalls(buildContestEntryPickService(integrationAdapters(prisma)), prisma);
}

/** The selection service (#324), as index.ts builds it. */
export function integrationSelectionService(prisma: AppDatabase, wiring: IntegrationSelectionWiring): SelectionService {
  const adapters = integrationAdapters(prisma);
  const logger = wiring.logger ?? fakeLogger();
  return buildSelectionService(adapters, {
    now: () => new Date(),
    pickWrites: buildContestEntryPickService(adapters, logger),
    tiers: integrationTiers(prisma),
    entryReceipts: integrationContestService(prisma, wiring),
    entryDetails: integrationContestService(prisma, wiring),
    domainEvents: wiring.domainEvents,
    logger,
  });
}

/**
 * Every clock-driven email's sweep (#845, #3415), by kind, as the app builds them: from their due
 * reads and the job starter only, apart from their job handlers.
 */
export function integrationDueSweeps(prisma: AppDatabase, wiring: {
  jobs: BackgroundJobQueue<typeof JobStartedAs.FOLLOW_UP>;
  email: Pick<EmailService, 'toldAbout' | 'leaguesToldAbout'>;
  readConfig: () => EmailConfig;
  logger?: FastifyBaseLogger;
}): Record<DueNotificationKind, DueNotifications> {
  const adapters = integrationAdapters(prisma);
  const sweeps = createDueNotificationSweeps(adapters, { ...wiring, scheduleJobs: (schedule) => scheduleDoorOf(wiring.jobs, schedule), offerings: integrationNoticeOfferings(prisma), pageSize: TEST_TUNING.size.workPage });
  const of = (kind: DueNotificationKind): DueNotifications => {
    const found = sweeps.find((due) => due.kind === kind);
    if (found === undefined) throw new Error(`No ${kind} sweep was built`);
    // As the app's sweep loop runs it, in a sweep's job start scope (#3414).
    return calledVia(found.notifications, viaSweep);
  };
  return {
    [DueNotificationKind.ENTRY_REMINDERS]: of(DueNotificationKind.ENTRY_REMINDERS),
    [DueNotificationKind.COMMISSIONER_NOTICES]: of(DueNotificationKind.COMMISSIONER_NOTICES),
    [DueNotificationKind.DRAFT_EVENT_NOTICES]: of(DueNotificationKind.DRAFT_EVENT_NOTICES),
    [DueNotificationKind.MEMBER_JOINED_NOTICES]: of(DueNotificationKind.MEMBER_JOINED_NOTICES),
    [DueNotificationKind.PLAN_PREVIEW_NOTICES]: of(DueNotificationKind.PLAN_PREVIEW_NOTICES),
  };
}

/** The prediction service (#716), as index.ts builds it. */
export function integrationPredictionService(prisma: AppDatabase, wiring: IntegrationSelectionWiring): PredictionService {
  const adapters = integrationAdapters(prisma);
  const receipts = integrationEntryReceipts(prisma, wiring);
  // As its entry points call it (#3414): a member's pick requests, and the void jobs in their unit of work, where a void takes its event's lock (#3113).
  return calledVia(buildPredictionService(adapters, {
    entryDetails: integrationContestService(prisma, wiring),
    now: () => new Date(),
    ...(receipts && { receipts }),
    domainEvents: wiring.domainEvents,
    logger: wiring.logger ?? fakeLogger(),
  }), viaMemberRequest, { voidUnplayedGamePicks: viaJobUnit, reopenVoidedEntryWeeks: viaJobUnit });
}

/** The squares service (#1760), as index.ts builds it. */
export function integrationSquaresService(prisma: AppDatabase, wiring: Omit<IntegrationSelectionWiring, 'domainEvents'> = {}): SquaresService {
  const adapters = integrationAdapters(prisma);
  const receipts = integrationEntryReceipts(prisma, { ...wiring, domainEvents: testDomainEvents() });
  return buildSquaresService(adapters, {
    now: () => new Date(),
    ...(receipts && { receipts }),
    logger: wiring.logger ?? fakeLogger(),
  });
}

/** The commissioner notices' read of the default setups' offerings (#3955), as index.ts gives it. */
export function integrationNoticeOfferings(prisma: AppDatabase = getAppPrisma()) {
  return createNoticeOfferingsReader(integrationAdapters(prisma));
}

/** The event field writes a field service makes (#2026), as index.ts gives them. */
export function integrationPlayerFieldRows(domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>, prisma: AppDatabase = getAppPrisma()) {
  return (input: Parameters<typeof writePlayerFieldRows>[1]) => writePlayerFieldRows(integrationAdapters(prisma), input, domainEvents);
}

/** The services the events routes are given, as index.ts builds them (#3004). */
export function integrationEventsModuleServices(
  prisma: AppDatabase,
  wiring: { providerRegistry: ProviderRegistry; webhooks: Pick<ProviderWebhookSwitch, 'isOn'>; domainEvents: DomainEvents; sportEventServices?: SportEventServices },
) {
  const adapters = integrationAdapters(prisma);
  const sportEventServices = wiring.sportEventServices ?? integrationSportEventServices(prisma);
  return {
    sportEventServices,
    sportLeaguePageService: buildSportLeaguePageService(adapters, { now: () => new Date(), webhooks: wiring.webhooks, findings: integrationSyncFindings(prisma), logger: fakeLogger() }),
    seasonSlotGamesService: buildSeasonSlotGamesService(adapters, { seasonSchedule: integrationSeasonSchedule(prisma, wiring.providerRegistry), findingViews: integrationSyncFindings(prisma), unitOfWork: new PrismaUnitOfWork(prisma, ROUTE_UNIT_OF_WORK) }),
    seasonSlotWindowService: buildSeasonSlotWindowService(adapters, { domainEvents: wiring.domainEvents, derivations: integrationEventDerivations(prisma, { domainEvents: wiring.domainEvents }) }),
    lockTimes: integrationAdminLockTimes(prisma, wiring.domainEvents),
    unplacedGames: buildUnplacedGamesRead(adapters, { registry: wiring.providerRegistry, providerGames: sportEventServices.providerGames }),
  };
}

/**
 * The lock time service as the events routes have it (#3080): a root admin's lock move answers who
 * the lock-moved email tells from the app's own contest notices, as app.ts wires them.
 */
export function integrationAdminLockTimes(prisma: AppDatabase = getAppPrisma(), domainEvents: DomainEvents = testDomainEvents()): LockTimeService {
  const logger = fakeLogger();
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig: integrationEmailConfig, planEntitlements: integrationPlanEntitlements(prisma), logger });
  const notices = createContestNotices(integrationAdapters(prisma), { tiers: integrationTiers(prisma), email, jobs: integrationBackgroundJobs(prisma).queue, appBaseUrl: 'https://app.example.test', logger });
  return buildLockTimeService(integrationAdapters(prisma), { domainEvents, toldOfLockMove: notices, logger, now: () => new Date() });
}

/** A job's unit of work, as the app's runner opens one: what a sync's own write steps run in when a test builds the sync. */
export function integrationJobUnitOfWork(prisma: AppDatabase = getAppPrisma()): PrismaUnitOfWork {
  return new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK);
}

/** What a roster sync reads a player's name and its standing overrides through, and the unit of work it writes in (#3285). */
export function integrationRosterParticipants(prisma: AppDatabase = getAppPrisma()) {
  const { participants, ingestion, adminOverrides } = integrationOwners(prisma);
  return {
    participants: participants.participants,
    seasonTeams: integrationAdapters(prisma).bracketSeats,
    positionCodes: ingestion.providerDefinitionMappings,
    adminOverrides: adminOverrides.adminOverrides,
  };
}

/** The participants routes' service, as index.ts builds it (#3004). */
export function integrationParticipantService(prisma: AppDatabase, domainEvents: DomainEvents, logger: FastifyBaseLogger = fakeLogger()): AppParticipantService {
  return buildParticipantService(integrationAdapters(prisma), { domainEvents, now: () => new Date(), logger });
}

/** The email outbox's ports and unit of work, as index.ts gives them (#3004). */
export function integrationEmailOutboxDeps(prisma: AppDatabase = getAppPrisma()) {
  return { ports: integrationAdapters(prisma), delivery: integrationOwners(prisma).email.emailDelivery, unitOfWork: new PrismaUnitOfWork(prisma, ROUTE_UNIT_OF_WORK), tuning: TEST_EMAIL_TUNING, jwtSecret: TEST_JWT_CREDENTIAL, smtpLogin: null, deployment: systemConfig.deployment };
}

/** A league's championship standings (#863), as index.ts builds them. */
export function integrationChampionship(prisma: AppDatabase = getAppPrisma()): ChampionshipService {
  return buildChampionshipService(integrationAdapters(prisma), {});
}

/** The event page service, as index.ts wires it. */
export function integrationEventPages(prisma: AppDatabase = getAppPrisma(), adapters: ReturnType<typeof integrationAdapters> = integrationAdapters(prisma)): EventPageService {
  return createEventPageService({
    now: () => new Date(),
    pages: adapters.eventPageReader,
    sportEvents: adapters.sportEvents,
    openingReader: () => createContestOpeningReader(integrationAdapters(prisma)),
    clutchCardOffering: adapters.clutchCardOfferings,
    pollSizes: adapters.leaguePollSizes,
    contestTypeDefinitions: adapters.contestTypeDefinitions,
    scoringProfiles: adapters.platformScoringProfiles,
  });
}

export function integrationBackgroundJobs(prisma: AppDatabase = getAppPrisma()): {
  queue: BackgroundJobQueue<typeof JobStartedAs.FOLLOW_UP>;
  runWith: (handlers: Partial<BackgroundJobHandlers>, abandonedRuns?: Pick<ProviderSyncRunLedger, 'failAbandonedRunsOfJob'>) => BackgroundJobRunner;
} {
  const adapters = integrationAdapters(prisma);
  const queue = buildBackgroundJobQueue(adapters, { startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), currentStart: testCurrentJobStart });
  return {
    queue,
    // A job given up after its leases kept lapsing fails the sync runs it left in progress (#1828).
    runWith(handlers, abandonedRuns = buildProviderSyncRunLedger(adapters, { now: () => new Date() })) {
      // A real unit of work, as index.ts wires it: a handler that throws rolls its writes back.
      const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
        unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
        jobs: integrationOwners(prisma).jobQueue.jobDelivery,
        handlers: jobHandlers(handlers),
        abandonedRuns: { failRunsOfJob: (job) => abandonedRuns.failAbandonedRunsOfJob(job.id, submittedSyncRunIdsOf(job)) },
      });
      queue.wakes(runner);
      return runner;
    },
  };
}

/**
 * An event lifecycle for a test about the event services themselves rather than what follows a
 * change: its follow-ups go through the app's handler map onto the job table, with no template
 * contests and nobody told (`testDomainEvents`). It runs no settle job: its settlement throws
 * (`NO_SETTLE_JOBS`), so a settlement test builds a lifecycle with the settlement it watches.
 */
export function integrationEventLifecycle(prisma: AppDatabase = getAppPrisma(), now?: () => Date): EventLifecycleService {
  const { queue } = integrationBackgroundJobs(prisma);
  const lifecycle = createEventLifecycleService(integrationAdapters(prisma), { domainEvents: testDomainEvents({ queue }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(prisma), goLiveJobs: queue, now: now ?? (() => new Date()), goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs });
  // The go-live job, called directly, ends as the runner ends it: its next run is written to the job table.
  const answerGoLive = lifecycle.activateEventContests.bind(lifecycle);
  lifecycle.activateEventContests = (payload) => endJobAnswer(() => answerGoLive(payload));
  // Its settle jobs run as the runner runs them (#3414); a status move opens the entry point the test stands for.
  return calledVia(lifecycle, { settleFinishedGameContests: viaJobHandler, settleGameContest: viaJobHandler, listSlotContestsToSettle: viaJobHandler, settleSlotContest: viaJobHandler, sportEventRescheduledJobs: viaJobHandler });
}

/**
 * A job handler's run, answered and ended as the app's runner runs and ends it (#3152, #3414):
 * under the job handler's start, the jobs it answers are written to the job table, and its end is
 * told how many were. For a test that calls a handler directly rather than through the runner.
 */
export async function endJobAnswer<Outcome extends AnyBackgroundJobOutcome>(run: () => Promise<BackgroundJobAnswer<Outcome>>): Promise<BackgroundJobEnd<Outcome>> {
  const jobs = integrationAdapters().backgroundJobs;
  // The run opens its own units, as its handler does under the runner (a job in parts commits each
  // part alone, and a failed run keeps what its named units wrote); the jobs it answers are queued in one.
  return viaJobHandler(async () => endOfAnswer(await run(), (requests) => asJobUnit(() => jobs.enqueueAll(requests))));
}

/**
 * One item's try of a job with items, answered and ended as the app's runner runs and ends it
 * (#4552): in a unit of work of its own, under the job handler's start, with the jobs it answers
 * written to the job table in that unit. For a test that calls an item's handler directly.
 */
export async function endJobItemAnswer(run: () => Promise<JobItemAnswer>): Promise<JobItemEnd> {
  const jobs = integrationAdapters().backgroundJobs;
  return viaJobHandler(() => asJobUnit(async () => {
    const answer = await run();
    if (!(answer instanceof JobItemQueues)) return answer;
    await jobs.enqueueAll(answer.jobs);
    return answer.end;
  }));
}

/**
 * The lifecycle whose slot settle job (its list and each contest's item) runs over the given
 * settlement (18.A, #4552), its jobs on the integration queue. For a test of that job's list or item.
 */
export function integrationSlotSettleLifecycle(contestSettlement: ContestSettlementService, prisma: AppDatabase = getAppPrisma(), now: () => Date = () => new Date()): EventLifecycleService {
  const { queue } = integrationBackgroundJobs(prisma);
  return createEventLifecycleService(integrationAdapters(prisma), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now, domainEvents: testDomainEvents({ queue }), contestSettlement, jobs: queue, findings: integrationSyncFindings(prisma), goLiveJobs: queue });
}

/**
 * A root admin's Re-settle of a slot (18.B), as index.ts wires it: over the app's one settlement
 * and the sync findings, its jobs on the integration queue.
 */
export function integrationSlotResettles(
  prisma: AppDatabase = getAppPrisma(),
  wiring: { settlement?: ContestSettlementService; domainEvents?: DomainEvents; email?: EmailService } = {},
): SlotResettleService {
  const jobs = integrationBackgroundJobs(prisma).queue;
  const domainEvents = wiring.domainEvents ?? testDomainEvents({ queue: jobs });
  return buildSlotResettleService(integrationAdapters(prisma), {
    recheckMs: TEST_TUNING.checkEvery.regularMs,
    now: () => new Date(),
    settlement: wiring.settlement ?? calledVia(createContestSettlementService(integrationAdapters(prisma), undefined, { domainEvents, ...integrationSettlementWiring(prisma) }), viaJobHandler),
    findings: integrationSyncFindings(prisma),
    domainEvents,
    jobs,
    ownRequestJobs: jobs.as(JobStartedAs.OWN_REQUEST),
    notices: createSlotResettleNotices(integrationAdapters(prisma), { email: wiring.email ?? emailServiceInto(), appBaseUrl: systemConfig.deployment.appBaseUrl }),
  });
}

/**
 * The slot status service (#2013) as index.ts builds it: the system's slot status from Matches,
 * over the event lifecycle and the sync findings.
 */
export function integrationSlotStatuses(
  prisma: AppDatabase = getAppPrisma(),
  wiring: { eventLifecycle?: EventLifecycleService; domainEvents?: DomainEvents } = {},
): SlotStatusService {
  return buildSlotStatusService(integrationAdapters(prisma), {
    now: () => new Date(),
    eventLifecycle: wiring.eventLifecycle ?? integrationEventLifecycle(prisma),
    domainEvents: wiring.domainEvents ?? testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue }),
    findings: integrationSyncFindings(prisma),
    competitions: integrationSeasonCompetitionStatuses(prisma),
    unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
  });
}

/** A root admin's slot status move by hand (#2013) as index.ts builds it, derived through the event derivations (#3389). */
export function integrationAdminSlotStatuses(
  prisma: AppDatabase = getAppPrisma(),
  wiring: { eventLifecycle?: EventLifecycleService; domainEvents?: DomainEvents } = {},
): AdminSlotStatusService {
  const domainEvents = wiring.domainEvents ?? testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue });
  // Its methods are a root admin's routes (#3414): a test that names its signed-in admin opens
  // `viaAdmin` with that person around the call. A slot's move takes its event's row lock first
  // (#3080), which holds only inside the unit of work its route opens, so it runs in one.
  return eachCallAsWriteRoute(calledVia(buildAdminSlotStatusService(integrationAdapters(prisma), {
    now: () => new Date(),
    domainEvents,
    derivations: integrationEventDerivations(prisma, { ...wiring, domainEvents }),
    competitions: integrationSeasonCompetitionStatuses(prisma),
  }), viaRootAdminRequest), ['setSlotStatus']);
}

/** The slot tiebreaker game rule (#2048) as index.ts builds it. */
export function integrationSlotTiebreakers(prisma: AppDatabase = getAppPrisma(), domainEvents: DomainEvents = testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue }), now: () => Date = () => new Date()): SlotTiebreakerService {
  // Its rule is the event derivation's step, which holds the unit of work; its choice a root admin's route (#3414).
  return calledVia(new SlotTiebreakerService({ years: integrationAdapters(prisma).championshipYears, eventResults: integrationEventResults(prisma, domainEvents), now, slots: createSlotTiebreakerReader(integrationAdapters(prisma)), games: integrationAdapters(prisma).slotTiebreakers, eventRows: integrationAdapters(prisma).sportEvents, findings: integrationSyncFindings(prisma), domainEvents }), { refreshHeld: viaJobUnit, chooseTiebreakerGame: viaRootAdminWriteRoute });
}

/**
 * An event's derived facts (#3111) as index.ts builds them: slot dates, lock times, tiebreaker
 * games, and slot, event, competition and phase status, written in the unit of work of the write
 * they follow. `now` is the clock of its lock and tiebreaker steps.
 */
export function integrationEventDerivations(
  prisma: AppDatabase = getAppPrisma(),
  { now = () => new Date(), ...wiring }: { eventLifecycle?: EventLifecycleService; domainEvents?: DomainEvents; now?: () => Date } = {},
): EventDerivations {
  const domainEvents = wiring.domainEvents ?? testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue });
  // A write's derivation runs in the writer's entry point; one a test runs directly stands for the feed's sync job (#3414).
  return calledVia(new EventDerivations({
    dates: integrationSeasonSlotDates(prisma, domainEvents),
    locks: buildLockTimeService(integrationAdapters(prisma), { domainEvents, toldOfLockMove: REFRESH_TELLS_NO_ONE_BY_HAND, now }),
    tiebreakers: integrationSlotTiebreakers(prisma, domainEvents, now),
    slotStatuses: integrationSlotStatuses(prisma, { ...wiring, domainEvents }),
    competitions: integrationSeasonCompetitionStatuses(prisma),
    results: integrationEventResults(prisma, domainEvents),
    schedule: integrationAdapters(prisma).sportEvents,
    eventRows: integrationAdapters(prisma).sportEvents,
    unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
  }), { afterWrite: viaJobHandler, afterResults: viaJobHandler });
}

/** The results step (#3113) as index.ts builds it: the one raiser of result changes, with each event's new results version. */
export function integrationEventResults(prisma: AppDatabase = getAppPrisma(), domainEvents: DomainEvents = testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue })): EventResults {
  return new EventResults({ domainEvents, sportEvents: integrationAdapters(prisma).sportEvents });
}

/**
 * The event derivation's lock step never asks who a root admin's lock move would tell (#3080): that is
 * the lock routes' read, which the app's own notices answer.
 */
const REFRESH_TELLS_NO_ONE_BY_HAND = { lockMovedReach: unexercised('SportEventChangedNotice.lockMovedReach') };

/** What an event's release asks about it (#3993), as the app builds it: with the slot definitions the event plays, which its release has read: `slotDefinitionIds` where a test counts the reader's own statements. */
export async function integrationReleaseFacts(event: { id: string; sportLeagueId: string; format: CompetitionFormat | null; slotDefinitionIds?: readonly string[] }): Promise<SportEventReleaseFacts> {
  const { contestSetups, eventSeasons } = integrationAdapters();
  const slotDefinitionIds = event.slotDefinitionIds
    ?? (await getPrisma().sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } })).map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId);
  return new EventReleaseFactsReader({ setups: contestSetups, seasons: eventSeasons }).read({ ...event, slotDefinitionIds });
}

/** Each event's slot its own team set is on, by event, as the field's readers name it to the field (#3993). */
export async function ownSetSlotIds(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  return new Map([...(await integrationAdapters().eventSetSlots.findContestSetSlots(sportEventIds, OWN_TEAM_SET))].map(([sportEventId, slot]) => [sportEventId, slot.id]));
}

/** The lock time service (#3077) as index.ts builds it: the one writer of slot and Game locks. */
export function integrationLockTimes(prisma: AppDatabase = getAppPrisma()): LockTimeService {
  // Its refresh is the event derivation's step (#3414), run in the writer's unit of work, here a job's.
  return calledVia(buildLockTimeService(integrationAdapters(prisma), { domainEvents: testDomainEvents(), toldOfLockMove: REFRESH_TELLS_NO_ONE_BY_HAND, now: () => new Date() }), viaJobUnit);
}

/**
 * The Season competition and phase status service (#2158) as index.ts builds it: its moves'
 * follow-up jobs on the integration queue, its champion findings through the sync findings.
 */
export function integrationSeasonCompetitionStatuses(
  prisma: AppDatabase = getAppPrisma(),
): SeasonCompetitionStatusService {
  return buildSeasonCompetitionStatusService(integrationAdapters(prisma), {
    findings: integrationSyncFindings(prisma),
  });
}

/**
 * The box score writer's scoring as index.ts wires it (#3118): the one scorer of players' Game
 * points, run in the stat write's unit of work.
 */
export function integrationBoxScoreScoring(prisma: AppDatabase = getAppPrisma(), domainEvents: DomainEvents = testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue })): { scores: GamePlayerScoreService; unitOfWork: PrismaUnitOfWork; eventRows: Pick<SportEventRepository, 'lockForWrite'> } {
  const ports = integrationAdapters(prisma);
  return {
    eventRows: ports.sportEvents,
    scores: new GamePlayerScoreService({ now: () => new Date(), scores: ports.gamePlayerScores, stats: ports.gamePlayerStats, contests: ports.playerPickContests, profiles: ports.platformScoringProfiles, eventRows: ports.sportEvents, eventResults: integrationEventResults(prisma, domainEvents) }),
    unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
  };
}

/** EMAIL_CONFIG's defaults, for event services a test builds with no settings of its own (#1735). */
export const integrationEmailConfig = (): EmailConfig => EMAIL_SETTINGS.defaults('prod');

/** The event services over `integrationEventLifecycle`, for a test of the services themselves. */
export function integrationSportEventServices(prisma: AppDatabase = getAppPrisma(), providers?: SportDataProviderLookup): SportEventServices {
  const domainEvents = testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue });
  return fedAsTheSyncJobs(prisma, createSportEventServices(integrationAdapters(prisma), undefined, integrationTiers(prisma), integrationEventLifecycle(prisma), domainEvents, integrationSyncFindings(prisma), integrationEmailConfig, providers, integrationSeasonSchedule(prisma), (input) => writePlayerFieldRows(integrationAdapters(prisma), input, domainEvents), integrationEventDerivations(prisma, { domainEvents }), true, integrationBoxScoreScoring(prisma, domainEvents), integrationSlotResettles(prisma, { domainEvents }), new PrismaUnitOfWork(prisma, ROUTE_UNIT_OF_WORK), integrationAdminLockTimes(prisma, domainEvents)));
}

/** The event games reader as the app builds it (#3964): what the feed's placement reads an event's stored games through. */
export function integrationEventGames(prisma: AppDatabase = getAppPrisma()): EventGamesReader {
  return createEventGamesReader(integrationAdapters(prisma));
}

/**
 * A field sync's write as the app builds it (#3061): the event's field, then the games its detail
 * lists, in one unit of work, run as the SYNC_EVENT_FIELD job runs it. `providerGames` stands in for
 * the slate where a test needs its games step to fail.
 */
export function integrationEventDetailWrite(prisma: AppDatabase = getAppPrisma(), options: { providerGames?: Pick<ProviderGameSlateService, 'syncGames'> } = {}): EventDetailWrite {
  const persistence = new IngestionPersistence(integrationAdapters(prisma), testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue }), () => new Date(), undefined, integrationSyncFindings(prisma));
  const providerGames = options.providerGames ?? integrationSportEventServices(prisma).providerGames;
  return calledVia(new EventDetailWrite({ years: integrationAdapters(prisma).championshipYears, eventRows: integrationAdapters(prisma).sportEvents, unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK), persistence, providerGames }), viaJobHandler);
}

/**
 * A field sync's write as the SYNC_EVENT_FIELD job runs it: inside the job's one unit of work
 * (#3061), where the write takes its event's lock before it reads the standing overrides (#3501).
 * For a test that builds `IngestionPersistence` itself: `calledVia(persistence, viaFieldSyncUnit)`.
 */
export const viaFieldSyncUnit: AsyncTestEntryPoint = (work) => viaJobHandler(() => unitOfWork(getAppPrisma(), work, JOB_UNIT_OF_WORK));

/**
 * A score sync's write as the score publisher runs it: inside the batch's one unit of work, where a
 * golf round write takes its event's lock before it reads the standing round overrides (#3501).
 * For a test that calls `persistRoundUpdatesForSportEvent` itself.
 */
export const viaScoreSyncUnit: AsyncTestEntryPoint = (work) => viaJobHandler(() => unitOfWork(getAppPrisma(), work, JOB_UNIT_OF_WORK));

/**
 * The event services with the methods the feed's sync jobs call run as those jobs run them (#3414),
 * so a test that stands for a sync calls them directly. A root admin's methods open no entry point
 * here: a test calling one directly opens `viaAdmin` with its signed-in admin, since the job it
 * queues names that person; a Season slot's seat write opens its route's unit of work. The games sync runs in the field sync's unit of work as `EventDetailWrite`
 * opens it (#3061), since it undoes a refused slate as one step of that unit.
 */
function fedAsTheSyncJobs(prisma: AppDatabase, services: SportEventServices): SportEventServices {
  const inFieldSyncUnit: AsyncTestEntryPoint = (work) => viaJobHandler(() => unitOfWork(prisma, work, JOB_UNIT_OF_WORK));
  return {
    ...services,
    sportEvents: calledVia(services.sportEvents, { importProviderSeason: viaJobHandler, keepProviderEventsCurrent: viaJobHandler, tellSettledStart: viaJobHandler, autoReleaseEvent: viaJobHandler }),
    matchResults: calledVia(services.matchResults, { recordResults: inFieldSyncUnit }),
    strokePlayResults: calledVia(services.strokePlayResults, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }),
    raceResults: calledVia(services.raceResults, { persistSessionUpdatesForSportEvent: viaScoreSyncUnit }),
    providerGames: calledVia(services.providerGames, inFieldSyncUnit),
    // A seat write runs in its route's unit of work, and a seated field follows its seats in the
    // field sync's: both take the event's lock before they read the field (#3501).
    seats: eachCallAsWriteRoute(calledVia(services.seats, { followLoadedBracket: inFieldSyncUnit }), ['setSeasonSlotSeats', 'setPlayInLinks']),
    field: calledVia(services.field, { followSeats: inFieldSyncUnit }),
  };
}

/**
 * The Provider rows as the app wires them (#1997, #3383): the table's reads, BALLDONTLIE's webhook
 * switch with the test secret, the lookup a sport league's sync is checked against, and the
 * Providers page's saves. No adapter is built from the rows: a test registers its own providers.
 */
export function integrationProviderSettings(prisma: AppDatabase, registry: ProviderRegistry) {
  const adapters = integrationAdapters(prisma);
  const webhooks = new ProviderWebhookSwitch(adapters.providerSettings, { [ProviderCode.BALLDONTLIE]: systemConfig.credentials.balldontlieWebhookSecret });
  return {
    /** The Provider table's reads, as the services that read rows each time are given them (#3383). */
    rows: adapters.providerSettings,
    webhooks,
    providers: providerLookupOf(adapters.providerSettings, registry),
    settingsService: buildProviderSettingsService(adapters, { webhooks, allowsTestData: true }),
    documentService: buildProviderDocumentService(adapters, { jobs: integrationBackgroundJobs(prisma).queue, findings: integrationSyncFindings(prisma), allowsTestData: true, now: () => new Date() }),
  };
}

/** The events sync's Season team writer (#2182, 10h.2c.3), as index.ts wires it. */
export function integrationSeasonTeams(prisma: AppDatabase = getAppPrisma(), findings: ProviderSyncFindingService = integrationSyncFindings(prisma)): IngestionPersistence {
  return calledVia(new IngestionPersistence(integrationAdapters(prisma), testDomainEvents(), () => new Date(), undefined, findings), viaJobHandler);
}

/** The seeded Provider row's id (`providers.id`) for a provider code: what a sync's findings are raised under (#3406). */
export async function providerRowIdOf(code: ProviderCode, prisma: AppDatabase = getAppPrisma()): Promise<string> {
  return (await prisma.provider.findUniqueOrThrow({ where: { code }, select: { id: true } })).id;
}

/** The sync findings service (#1999) as index.ts builds it; a test may pass Provider rows of its own. */
export function integrationSyncFindings(
  prisma: AppDatabase = getAppPrisma(),
  providers: Pick<ProviderSettingsRepository, 'findAll'> = integrationAdapters(prisma).providerSettings,
  /** The clock a test's sync runs on, so a resolve by the run's start compares like with like. */
  now?: () => Date,
): ProviderSyncFindingService {
  const adapters = integrationAdapters(prisma);
  const jobs = buildBackgroundJobQueue(adapters, { startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), currentStart: testCurrentJobStart });
  return buildProviderSyncFindingService(adapters, {
    offers: buildAdminOverrideOffers(adapters, now ?? (() => new Date())),
    now: now ?? (() => new Date()),
    providers,
    participants: buildParticipantService(adapters, { domainEvents: testDomainEvents(), now: () => new Date() }),
    jobs,
    ownRequestJobs: jobs.as(JobStartedAs.OWN_REQUEST),
    domainEvents: testDomainEvents({ queue: jobs }),
  });
}

/**
 * The event sync jobs (#2009) as index.ts builds them, over `registry`'s providers and the feed
 * writes `callbacks` stands for, on the ingestion schedule's defaults unless a test passes its own.
 */
export function integrationEventSyncJobs(
  registry: ProviderRegistry,
  callbacks: IngestionCallbacks,
  options: {
    prisma?: AppDatabase;
    schedule?: { getConfig(): Promise<IngestionScheduleConfig> };
    /** The sync findings each run's outcome checks, as index.ts gives the ledger; none by default. */
    findings?: Pick<ProviderSyncFindingService, 'checkEvent' | 'checkRunOutcome'>;
  } = {},
): EventSyncJobs {
  const prisma = options.prisma ?? getAppPrisma();
  const adapters = integrationAdapters(prisma);
  const syncRunLedger = buildProviderSyncRunLedger(adapters, { now: () => new Date(), ...(options.findings && { findings: options.findings }) });
  return buildEventSyncJobs(adapters, {
    now: () => new Date(),
    feeds: new EventFeedSync(registry, callbacks, () => new Date()),
    syncRunLedger,
    runMarks: new FetchingJobRunMarks(syncRunLedger, integrationJobUnitOfWork(prisma)),
    registry,
    schedule: options.schedule ?? { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) },
  });
}

/** Get the shared Fastify app instance (created once per test suite). */
export function getApp(): FastifyInstance {
  return app;
}

/** The CDN invalidations the app's admin saves have asked for; `reset` it before the save a test checks. */
export function getCdnInvalidations(): RecordingCdnInvalidator {
  return cdn;
}

/** The shared app's provider registry, for a test that registers a provider of its own. */
export function getProviderRegistry(): ProviderRegistry {
  return providerRegistry;
}

/** The tests' own client, for seeds, reads that check what was written, and cleanup. Its statements are not planned. */
export function getPrisma(): PrismaClient {
  return prisma;
}

/**
 * The app's client, for repositories, adapters and services a test builds itself: its statements
 * are planned by the missing-index check, as the app's own are (#1301).
 */
export function getAppPrisma(): AppDatabase {
  return appPrisma;
}

/**
 * The job types the test app's runner runs. A job of any other type fails ("No X job was expected
 * in this test"), so a test whose code queues a job it did not expect sees it fail rather than
 * pass unnoticed; a test about one of those builds a runner with that job's handler itself.
 */
const TEST_APP_JOB_TYPES = [
  'SYNC_LEAGUE_EVENTS',
  'REFRESH_EVENT_DERIVATIONS',
  'SPORT_EVENT_LIVE_STANDINGS',
  'CONTEST_LIVE_STANDINGS',
  'CONTEST_STANDINGS_MOMENT',
  'CONTEST_STARTED_EMAILS',
  'CONTEST_SETTLED_EMAILS',
  'CONTEST_EVENT_CHANGED_EMAILS',
  'CONTEST_RESULTS_CORRECTED_EMAILS',
  'RESETTLE_SLOT_CONTESTS',
  'RESETTLE_CONTEST',
  'CLOSE_RESETTLED_SLOT_FINDINGS',
  'SETTLE_SLOT_CONTESTS',
  'ACTIVATE_EVENT_CONTESTS',
  'RELEASE_SPORT_EVENT',
  'SETTLE_GAME_CONTESTS',
  'SETTLE_GAME_CONTEST',
  'RESOLVE_MAPPED_PARTICIPANT_FINDINGS',
  'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR',
  'CHECK_CHAMPIONSHIP_YEAR',
  'YEAR_IN_REVIEW_EMAILS',
  'CROWN_DUE_CUPS',
  'FLAG_CROWNED_CUP_CORRECTION',
  'SCORE_GAME_PLAYERS',
  // A join's at-once email to its commissioners (#3446), sent inline before it was a job.
  'LEAGUE_MEMBER_JOINED_EMAIL',
  // A joiner's welcome email (#3646), sent inline before it was a job.
  'LEAGUE_JOIN_SUCCESS_EMAIL',
  // A participant's new name moves the boards showing them (#3910): a rename's own follow-up.
  'RAISE_PARTICIPANT_EVENT_VERSIONS',
] as const satisfies readonly (keyof BackgroundJobHandlers)[];

/** The Prisma queries each answered request made, as its limit counts them (`REQUEST_QUERY_BUDGET`), newest last. */
const answeredRequestQueries: number[] = [];

/** The Prisma queries `call`, one request to the app, made: what a background computation it starts reads is not in it, as in the API. */
export async function requestQueryCount<Result>(call: () => Promise<Result>): Promise<{ result: Result; queries: number }> {
  const before = answeredRequestQueries.length;
  const result = await call();
  const answered = answeredRequestQueries.slice(before);
  if (answered.length !== 1) throw new Error(`Expected one counted request, but the app answered ${String(answered.length)}.`);
  return { result, queries: answered[0] };
}

/**
 * The app as it ships, assembled by the one root function `index.ts` calls (`composeApp`), on
 * `prisma`. Only the edges are the tests' own: the provider registry a test registers its fakes
 * on, sign-in limits no suite reaches, a CDN that records its calls, the
 * SNS double, and a job runner that is woken rather than timed and runs `TEST_APP_JOB_TYPES`.
 * Nothing is started: no scheduler, no sender timer, no runner poll.
 */
async function buildTestApp(prisma: AppDatabase): Promise<FastifyInstance> {
  const testApp = bareTestFastify();
  testApp.addHook('onResponse', (request, _reply, done) => {
    if (request.queryUsage !== undefined) answeredRequestQueries.push(request.queryUsage.queryCount);
    done();
  });
  const now = (): Date => new Date();
  const parts = composeApp(testApp, integrationOwners(prisma), {
    prisma,
    now,
    config: systemConfig,
    jobStarts: testJobStarts,
    role: taskRolePlan(systemConfig.deployment.role),
    providerRegistry,
    // Every suite signs in and signs up from one address; the limits' refusals have their own tests.
    signInRateLimit: new SignInRateLimit({ ...TEST_SIGN_IN_LIMITS, now, signInsPerAddressPerMinute: 1_000_000, signInsPerIdentifierPerMinute: 1_000_000, signUpsPerAddressPerMinute: 1_000_000 }),
    jobLock: new PostgresJobLock(TEST_DATABASE_CREDENTIAL, testApp.log),
    cdn,
    emailEvents: {
      verifier: new SnsMessageVerifier({ now, maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, failedFetchKeptMs: TEST_TUNING.email.failedCertificateKeptMs, fetchCertificate: integrationSns.fetchCertificate }),
      topicArn: TEST_TOPIC_ARN,
      // The app's own confirmer over a stand-in transport, so a confirmation inside a unit of work is refused (#3005).
      confirmSubscription: (subscribeUrl) => visitSubscribeUrl(subscribeUrl, { retryWaitsMs: TEST_TUNING.retry.tryHardMs, timeoutMs: TEST_TUNING.timeout.outboundCallMs }, () => {
        confirmedSnsSubscriptions.push(subscribeUrl);
        return Promise.resolve(new Response(null, { status: 200 }));
      }),
    },
    leagueMembershipCache,
  });
  // Settings are read before the app serves, as the app reads them when it is ready, with no
  // refresh timer. No adapter is built here: a test registers the providers it needs.
  await parts.appSettings.load();
  appSettings = parts.appSettings;
  // The outbox's sender has no timer here: a queued email wakes it, as in the app, and
  // deliverQueuedIntegrationEmail() waits for it to reach the sink.
  emailSender = parts.emailSender;
  // The job runner has no timer here: a queued job wakes it, as in the app, unless a test holds it.
  // The delivery port (#4552): handed to the job runners alone, as index.ts hands it.
  const { jobDelivery } = integrationOwners(prisma).jobQueue;
  const expected: Partial<BackgroundJobHandlers> = Object.fromEntries(TEST_APP_JOB_TYPES.map((type) => [type, parts.jobHandlers[type]]));
  const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, 
    now,
    unitOfWork: parts.jobUnitOfWork,
    jobs: jobDelivery,
    handlers: jobHandlers(expected),
    // A job given up after its leases kept lapsing fails the sync runs it left in progress (#1828).
    abandonedRuns: { failRunsOfJob: (job) => parts.providerSyncRunLedger.failAbandonedRunsOfJob(job.id, submittedSyncRunIdsOf(job)) },
  });
  backgroundJobRunner = runner;
  // The same runner over every handler the app has, for a test that follows a whole chain of jobs.
  everyJobRunner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, 
    now,
    unitOfWork: parts.jobUnitOfWork,
    jobs: jobDelivery,
    handlers: parts.jobHandlers,
    abandonedRuns: { failRunsOfJob: (job) => parts.providerSyncRunLedger.failAbandonedRunsOfJob(job.id, submittedSyncRunIdsOf(job)) },
  });
  parts.backgroundJobs.wakes({ wake: () => { if (!backgroundJobsHeld) runner.wake(); } });

  // The index check matches each statement to a declaring route's open request (#2825).
  indexCheck.watch(testApp);
  await testApp.ready();
  return testApp;
}

/**
 * Set up the Fastify app and Prisma client. Called once before all tests. `overrides` are system
 * config values the suite needs other than the defaults, by their environment names (#4468).
 */
export async function setupIntegrationTests(overrides: SystemConfigOverrides = {}): Promise<void> {
  systemConfig = testSystemConfig(overrides, await startIntegrationMailSink());
  // pool-master-rop.76.1 — bootstrap throws if JWT_SECRET is unset at the
  // moment a plugin/service reads it. Set before buildTestApp() so plugin
  // registration sees a value. Tests sign their own tokens with the same
  // literal (see JWT_SECRET const above) so verification at runtime stays
  // consistent.
  if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = JWT_SECRET;
  }
  // #134 — POOLMASTER_ENVIRONMENT is likewise required with no fallback, and
  // this config has no setupFilesAfterEach, so it is set here rather than in
  // tests/setup.ts. buildTestApp() creates a logger, which reads it. The version
  // comes from version-info.json, written by this config's globalSetup (#180).
  process.env.POOLMASTER_ENVIRONMENT ??= 'test';
  process.env.LOG_LEVEL ??= 'warn';
  // Query events feed statementLog, which the query-scaling tests count (#1242), and the app's
  // also feed the index check (#1243). The tests' own seeds, reads and cleanup go through a client
  // of their own, so the check plans only what the app sends.
  const testClient = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
  statementLog.watch(testClient);
  const appClient = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
  statementLog.watch(appClient);
  appClient.$on('query', (event) => indexCheck.receive(event));
  // Each relation loads with its own statement unless a read asks to join, as the API's client does (#2544).
  prisma = separateRelationLoads(testClient);
  // The client the tests' own repositories and the app's routes stand on refuses a write with no
  // unit of work open, as the API's does (#3005, #3697): a test writes as its real caller does.
  // It counts each request's queries against its route's limit, as the API's does (#4119).
  const appBase = countingQueries(separateRelationLoads(appClient));
  appPrisma = unitOfWorkClient(appBase, unitOfWorkLimits(systemConfig.tuning).request);
  await Promise.all([prisma.$connect(), appBase.$connect()]);
  await cleanupTestData();
  app = await buildTestApp(appPrisma);
}

/** Signs SNS messages the app's SES events route believes, as SNS would (#844 slice 4). */
export function getSnsSigner(): typeof integrationSns {
  return integrationSns;
}

/** The SubscribeURLs the SES events route has confirmed, oldest first. */
export function getConfirmedSnsSubscriptions(): readonly string[] {
  return confirmedSnsSubscriptions;
}

/**
 * Waits until every email the app has queued so far has been handed to the SMTP sink, the ones
 * its background jobs queue (#1387) included.
 */
export async function deliverQueuedIntegrationEmail(): Promise<void> {
  await drainBackgroundJobs();
  await emailSender?.drain();
}

/**
 * Waits until every email the app has queued so far has been handed to the SMTP sink, running no
 * background job: for a measured request whose own email would otherwise go out in its count or
 * after it, as the sender happens to wake.
 */
export async function deliverQueuedEmailAlone(): Promise<void> {
  await emailSender?.drain();
}

/** Runs every due background job the app has queued, and resolves once none is left. */
export async function drainBackgroundJobs(): Promise<void> {
  await backgroundJobRunner?.drain();
}

/**
 * Runs `call` and then every job it queued, and every job those queue in turn, each by the app's
 * own handler whatever its type: for a test about a whole chain of jobs. The shared runner, which
 * fails a job of a type no test app expects, is held meanwhile.
 */
export async function runningEveryBackgroundJob<Result>(call: () => Promise<Result>): Promise<Result> {
  return holdingBackgroundJobs(async () => {
    const result = await call();
    await everyJobRunner?.drain();
    return result;
  });
}

/**
 * Runs `call` with the app's background jobs held: a job it queues waits for a later
 * `drainBackgroundJobs`, so what `call` sends is the request's own statements alone.
 */
export async function holdingBackgroundJobs<Result>(call: () => Promise<Result>): Promise<Result> {
  backgroundJobsHeld = true;
  try {
    return await call();
  } finally {
    backgroundJobsHeld = false;
  }
}

/**
 * Runs `work` while no background job of `type` can be written, as a failed job insert would
 * leave it: a write that carries such a job fails, and shows what it leaves behind.
 */
export async function withBackgroundJobsFailing<Result>(type: string, work: () => Promise<Result>): Promise<Result> {
  if (!/^[A-Z_]+$/.test(type)) throw new Error(`Not a background job type: ${type}`);
  await getPrisma().$executeRawUnsafe(`ALTER TABLE background_jobs ADD CONSTRAINT test_failing_jobs CHECK (type <> '${type}') NOT VALID`);
  try {
    return await work();
  } finally {
    await getPrisma().$executeRawUnsafe('ALTER TABLE background_jobs DROP CONSTRAINT test_failing_jobs');
  }
}

/** The emails this worker's app has sent to the integration SMTP sink, oldest first (#442). */
export function getSentMail(): CapturedMail[] {
  if (!integrationSmtpServer) {
    throw new Error('Integration mail sink not started — call setupIntegrationTests() first.');
  }
  return integrationSmtpServer.messages;
}

/** Tear down after all tests. */
export async function teardownIntegrationTests(): Promise<void> {
  // Setup can fail before assigning these, and teardown must still run.
  const startedApp = app as FastifyInstance | undefined;
  const startedPrisma = prisma as PrismaClient | undefined;
  const startedAppPrisma = appPrisma as PrismaClient | undefined;
  if (startedApp) await startedApp.close();
  // Planned before disconnecting, and failed after the rest of teardown has run.
  const unindexed = startedPrisma ? await describeUnindexedScans() : null;
  await disconnectPlanPrisma();
  if (startedPrisma) await startedPrisma.$disconnect();
  if (startedAppPrisma) await startedAppPrisma.$disconnect();
  await stopIntegrationMailSink();
  if (unindexed !== null) throw new Error(unindexed);
}

/** Starts this worker's mail sink, and answers it as the mail server its app sends to. */
async function startIntegrationMailSink(): Promise<TestMailServer> {
  integrationSmtpServer ??= await startSmtpSinkServer();
  return { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(integrationSmtpServer.port), SMTP_FROM: 'noreply@integration.test' };
}

async function stopIntegrationMailSink(): Promise<void> {
  const server = integrationSmtpServer;
  integrationSmtpServer = undefined;
  await server?.close();
}

// ---------------------------------------------------------------------------
// Test data helpers
// ---------------------------------------------------------------------------

export interface TestUserResult {
  user: {
    id: string;
    email: string;
    username: string;
    firstName: string;
    lastName: string;
    displayName: string;
    isRootAdmin: boolean;
  };
  headers: Record<string, string>;
  accessToken: string;
}

/**
 * Create a real user in Postgres and return a valid JWT for authenticated requests.
 */
/**
 * Runs `work` as a root admin's request runs it (#3414), signed in as a root admin made for it, so
 * the jobs it queues name that person: for a test that calls a root admin's service directly.
 */
export async function asRootAdminRequest<T>(work: () => Promise<T>): Promise<T> {
  const admin = await createTestUser({ isRootAdmin: true });
  return viaAdmin(admin.user.id)(work);
}

/**
 * {@link asRootAdminRequest} as an entry point for `calledVia`, for a service whose methods a root
 * admin's routes call: each call is a request of its own, by a root admin made for it. It opens
 * only around async work, so `calledVia` takes it only for methods that answer a Promise.
 */
export const viaRootAdminRequest: AsyncTestEntryPoint = (work) => asRootAdminRequest(work);

/**
 * A root admin's write route as the app runs it: a request by a root admin made for it, and the
 * route's unit of work, for a service method that takes a row lock (#3555).
 */
export const viaRootAdminWriteRoute: AsyncTestEntryPoint = (work) => asRootAdminRequest(() => asWriteRoute(work));

/** A member's write route as the app runs it: a request with its unit of work, for a service method that takes a row lock (#3995). */
export const viaMemberWriteRoute: AsyncTestEntryPoint = (work) => viaMemberRequest(() => asWriteRoute(work));

/** A job's handler in its one unit of work, as the runner opens it, for a job that takes a row lock (#3555). */
export const viaJobUnit: AsyncTestEntryPoint = (work) => viaJobHandler(() => asJobUnit(work));

/** The password of a user `createTestUser` made without one of its own. */
export const TEST_USER_PASSWORD = 'TestPass123';

export async function createTestUser(overrides: {
  email?: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  displayName?: string;
  password?: string;
  isRootAdmin?: boolean;
} = {}): Promise<TestUserResult> {
  const id = randomUUID();
  // The whole id: eight characters of it collided once the local test database held tens of thousands of users.
  const email = overrides.email ?? `test-${id}@integration.test`;
  const username = overrides.username ?? email;
  const fallbackName = overrides.displayName ?? `Test User ${id.slice(0, 8)}`;
  const [fallbackFirstName = 'Test', ...fallbackLastParts] = fallbackName.split(/\s+/);
  const firstName = overrides.firstName ?? fallbackFirstName;
  const lastName = overrides.lastName ?? (fallbackLastParts.join(' ').trim() || 'User');
  const passwordHash = await bcrypt.hash(overrides.password ?? TEST_USER_PASSWORD, 10);

  const user = await prisma.user.create({
    data: {
      id,
      email,
      username,
      firstName,
      lastName,
      passwordHash,
      isRootAdmin: overrides.isRootAdmin ?? false,
    },
  });

  // #202 step 3.4 — `isRootAdmin` is signed into the token, as `AuthService.issueTokens`
  // does. It was omitted here because every root-admin route sat behind `adminAuth`, which
  // re-read the user from the database on every request (#195). The user operations take the
  // actor from the authenticated request instead, so the claim has to be present for a test
  // fixture to be a root admin at all.
  const accessToken = jwt.sign(
    { sub: user.id, email: user.email, isRootAdmin: user.isRootAdmin } satisfies jwt.JwtPayload,
    JWT_SECRET,
    { expiresIn: '15m' },
  );

  return {
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: `${user.firstName} ${user.lastName}`,
      isRootAdmin: user.isRootAdmin,
    },
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    accessToken,
  };
}

/**
 * Generate authenticated headers for an existing user (without creating in DB).
 */
export function authHeaders(userId: string, email: string): Record<string, string> {
  const accessToken = jwt.sign(
    { sub: userId, email } satisfies jwt.JwtPayload,
    JWT_SECRET,
    { expiresIn: '15m' },
  );
  return {
    authorization: `Bearer ${accessToken}`,
    'content-type': 'application/json',
  };
}


/**
 * Removes JSON body headers for bodyless POST/DELETE requests.
 * Some live Fastify routes reject an empty request body when the
 * content-type implies JSON content is present.
 */
export function withoutJsonBodyHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'content-type'),
  );
}

/**
 * Puts a settings group back to its defaults the way a root admin would: reads the group and
 * saves its defaults over the version it read. Tests that change a group call it afterwards.
 */
export async function restoreSettingsDefaults(headers: Record<string, string>, key: string): Promise<void> {
  const read = await getApp().inject({ method: 'GET', url: `/api/v1/platform/settings/${key}`, headers });
  const group = read.json<{ defaults: unknown; updatedAt: string | null }>();
  const saved = await getApp().inject({
    method: 'PUT',
    url: `/api/v1/platform/settings/${key}`,
    headers,
    payload: { key, value: group.defaults, expectedUpdatedAt: group.updatedAt },
  });
  if (saved.statusCode !== 200) throw new Error(`Restoring ${key} to its defaults answered ${String(saved.statusCode)}: ${saved.body}`);
}

/**
 * Build the canonical create-league payload used by integration tests.
 * This mirrors the active public create contract rather than older implicit defaults.
 */
export function buildCreateLeaguePayload(name: string, description?: string): {
  name: string;
  leagueCode: string;
  description?: string;
} {
  return {
    name,
    leagueCode: `INT${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    ...(description ? { description } : {}),
  };
}

/**
 * Build a contest-eligible event timing window relative to "now" so tests do
 * not silently become stale as calendar time advances.
 */
export function buildContestEligibleEventTiming(now: Date = new Date()): {
  sourceReceivedAt: Date;
  startDate: Date;
} {
  const sourceReceivedAt = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const startDate = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  return {
    sourceReceivedAt,
    startDate,
  };
}

/** Deletes the contests matching `where`, with their entries, standings, picks and configuration. */
export async function deleteTestContests(where: Prisma.ContestWhereInput): Promise<void> {
  const prisma = getPrisma();
  await cleanupContestArtifacts(prisma, await contestIdsWhere(prisma, where));
}

async function contestIdsWhere(database: PrismaClient, where: Prisma.ContestWhereInput): Promise<string[]> {
  return (await database.contest.findMany({ where, select: { id: true } })).map(({ id }) => id);
}

async function cleanupContestArtifacts(
  database: PrismaClient,
  contestIds: string[],
): Promise<void> {
  if (contestIds.length === 0) {
    return;
  }

  await database.contestEntryPick.deleteMany({
    where: {
      entry: {
        contestId: {
          in: contestIds,
        },
      },
    },
  });
  // A whole-Season contest's picks hold their entry without a cascade too (#2971).
  await database.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contestId: { in: contestIds } } } });
  // The golf extension cascades from the core standing.
  await database.contestEntryStanding.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contestEntry.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contestConfiguration.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contest.deleteMany({
    where: {
      id: {
        in: contestIds,
      },
    },
  });
}

async function cleanupSportEventParticipantArtifacts(
  database: PrismaClient,
  sportEventParticipantIds: string[],
): Promise<void> {
  if (sportEventParticipantIds.length === 0) {
    return;
  }

  // Matches name field rows and each other with RESTRICT foreign keys, so the whole bracket of
  // an event goes before its teams.
  await deleteMatchesAndOverrides(database, {
    sportEvent: {
      sportEventParticipants: { some: { id: { in: sportEventParticipantIds } } },
    },
  });
  await database.sportEventParticipantStanding.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  await database.contestEntryPick.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  // A valuation's overrides restrict its delete (#3287): they go first.
  const rowEvents = await database.sportEventParticipant.findMany({ where: { id: { in: sportEventParticipantIds } }, select: { sportEventId: true } });
  await database.adminOverride.deleteMany({ where: { valuation: { sportEventId: { in: [...new Set(rowEvents.map((row) => row.sportEventId))] }, sportEventParticipantId: { in: sportEventParticipantIds } } } });
  await database.sportEventSlotParticipantValuation.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  // A field row's overrides restrict its delete (#3499): they go first.
  await database.adminOverride.deleteMany({ where: { sportEventParticipantId: { in: sportEventParticipantIds } } });
  await database.sportEventParticipant.deleteMany({
    where: {
      id: {
        in: sportEventParticipantIds,
      },
    },
  });
}

/**
 * Clean up test data created during tests.
 * Deletes in reverse dependency order using explicit relation-aware Prisma filters.
 */
export async function cleanupTestData(): Promise<void> {
  await reopenEveryChampionshipYear(prisma);
  const users = await prisma.user.findMany({
    where: {
      email: {
        endsWith: INTEGRATION_TEST_EMAIL_DOMAIN,
      },
    },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);
  // Every event goes below, so every contest on one goes first.
  const providerSportEvents = await prisma.sportEvent.findMany({ select: { id: true } });
  const providerSportEventIds = providerSportEvents.map((event) => event.id);
  const providerSportEventParticipants = providerSportEventIds.length
    ? await prisma.sportEventParticipant.findMany({
        where: {
          sportEventId: {
            in: providerSportEventIds,
          },
        },
        select: {
          id: true,
          participantId: true,
        },
      })
    : [];
  const providerSportEventParticipantIds = providerSportEventParticipants.map((participant) => participant.id);

  // #202 — no `createdBy` arm. Leagues created through the service always carry the
  // creator's COMMISSIONER membership, so the membership filter covers those. A league a test
  // inserts directly often has no membership at all; every real league has its commissioner, so a
  // league with no member is a test's, whatever its code. The code prefixes cover the rest.
  const leagues = await prisma.league.findMany({
    where: {
      OR: [
        ...(userIds.length ? [{ memberships: { some: { userId: { in: userIds } } } }] : []),
        { memberships: { none: {} } },
        ...INTEGRATION_TEST_LEAGUE_CODE_PREFIXES.map((prefix) => ({
          leagueCode: { startsWith: prefix },
        })),
      ],
    },
    select: { id: true },
  });
  const leagueIds = leagues.map((league) => league.id);
  const contests = (leagueIds.length || providerSportEventIds.length)
    ? await prisma.contest.findMany({
        where: {
          OR: [
            { leagueId: { in: leagueIds } },
            { seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId: { in: providerSportEventIds } } } } } },
          ],
        },
        select: { id: true },
      })
    : [];
  const contestIds = contests.map((contest) => contest.id);

  await cleanupContestArtifacts(prisma, contestIds);
  await cleanupSportEventParticipantArtifacts(prisma, providerSportEventParticipantIds);

  // Addresses a test bounced; real addresses never end in the integration domain.
  await prisma.emailSuppression.deleteMany({
    where: { email: { endsWith: INTEGRATION_TEST_EMAIL_DOMAIN } },
  });

  // The outbox keeps an email when what it is about goes, and Findings counts every failed one, whoever
  // it was for (#4595), so all of them go, and before the leagues they are about.
  await prisma.emailMessage.deleteMany();

  if (leagueIds.length > 0) {
    await prisma.squadMembership.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    // #218 — squad-owner invitations hold an FK to the squad, so they must go first. This was
    // missing because no integration test created one until the membership-invariant suite: the
    // squad-owner invitation ACCEPT route was not even registered in this harness.
    await prisma.squadOwnerInvitation.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    // A closed year's standings and finishes, and a cup's, restrict their teams' delete (#4017): they go first.
    await prisma.leagueChampionshipYear.deleteMany({ where: { leagueId: { in: leagueIds } } });
    await prisma.cup.deleteMany({ where: { leagueId: { in: leagueIds } } });
    await prisma.squad.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    await prisma.leagueInvitation.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    await prisma.leagueMembership.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    await prisma.league.deleteMany({
      where: { id: { in: leagueIds } },
    });
  }

  await prisma.providerSyncRun.deleteMany();
  await prisma.providerSyncFinding.deleteMany();
  await prisma.backgroundJob.deleteMany();
  // Every override restricts the delete of its Game, side result or field row (#3499, #3500): they go first.
  await prisma.adminOverride.deleteMany();
  // Matches name field rows, rounds and each other with RESTRICT foreign keys, so the bracket goes first.
  await prisma.sportEventRoundMatch.deleteMany();
  await prisma.sportEventParticipantStanding.deleteMany();
  await prisma.sportEventSlotParticipantValuation.deleteMany();
  // A field row's overrides restrict its delete (#3499): they go first.
  await prisma.adminOverride.deleteMany({ where: { sportEventParticipantId: { not: null } } });
  await prisma.sportEventParticipant.deleteMany();
  await prisma.sportLeagueParticipantProviderMapping.deleteMany();
  // A bracket seat's Season team restricts that row's delete (#2182): the seats let go of it first.
  await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { seasonTeamId: { not: null } }, data: { seasonTeamId: null } });
  // A Season competition's champion restricts its participant's delete (#2158): the competitions let go first.
  await releaseSeasonChampions(prisma);
  // A week's poll row restricts its team's delete (#2165): the polls go first.
  await prisma.sportLeagueSeasonCompetitionSlotPollRank.deleteMany();
  await prisma.sportLeagueParticipant.deleteMany();
  // A slot's tiers (SportEventSlotTier) and the rounds must clear
  // before the SportEvent delete below.
  await prisma.sportEventSlotTier.deleteMany();
  await prisma.sportEventRound.deleteMany();
  // Every event goes, so every contest's link to one goes first (#713): those rows hold RESTRICT
  // foreign keys to the event, where a contest's single event column used to be set null.
  // Entries' slot rows and slot standings go with the covered slots they sit on (#2016).
  await prisma.contestSeasonSlot.deleteMany();
  await prisma.sportEvent.deleteMany();
  // A sport league that a contest template names is reference data (auto racing's series, seeded
  // with their points presets), and the template's foreign key restricts its delete: it stays.
  // So does every seeded league, which alone has a display order (the API sets none): US
  // Thoroughbred has no template of its own, only horse racing's every-race ones (#1716).
  // Sport rows are migration reference data too and always stay: without them a functional suite
  // run after this lane on the same database finds no sport to load into.
  // A test's league goes with its Seasons, whose slots, competitions and phases hold RESTRICT
  // foreign keys to the league's slot, competition and phase definitions, so they clear first (#2010: tests put events in
  // Season slots). A test's Season slot in a seeded league goes too.
  // A test's synced-slot template (`syncSlotsFor`) is no reference data: it goes, so its league does.
  // A contest's configuration restricts its template's delete (#2014): the contests made from it go first.
  await cleanupContestArtifacts(prisma, await contestIdsWhere(prisma, { configuration: { template: { templateKey: COVERING_TEMPLATE_KEY } } }));
  await prisma.contestConfigTemplate.deleteMany({ where: { templateKey: COVERING_TEMPLATE_KEY } });
  const testLeagues = { contestConfigTemplates: { none: {} }, displayOrder: null };
  const testLeagueIds = (await prisma.sportLeague.findMany({ where: testLeagues, select: { id: true } })).map(({ id }) => id);
  // A contest and a cup are in a Season of their league (#2014), whose delete they restrict.
  await cleanupContestArtifacts(prisma, await contestIdsWhere(prisma, { sportLeagueSeason: { sportLeagueId: { in: testLeagueIds } } }));
  await prisma.cup.deleteMany({ where: { sportLeagueId: { in: testLeagueIds } } });
  // A synced event's copy of a seeded league's test definition (`testSlotIdIn`, isTestData false)
  // goes too, with its synced Season slot, so the seeded league keeps only its own definitions.
  const copiedDefinitionIds = (await prisma.sportLeagueCompetitionSlot.findMany({ where: { key: { startsWith: SYNCED_SLOT_KEY_PREFIX } }, select: { id: true } })).map(({ id }) => id);
  // A test's cup definition listing a slot definition restricts its delete (#2036): the listing goes first.
  await prisma.sportLeagueCupDefinitionSlot.deleteMany({
    where: { OR: [{ sportLeagueId: { in: testLeagueIds } }, { sportLeagueCompetitionSlotId: { in: copiedDefinitionIds } }] },
  });
  await prisma.sportLeagueSeasonCompetitionSlot.deleteMany({
    where: { OR: [{ isTestData: true }, { sportLeagueId: { in: testLeagueIds } }, { sportLeagueCompetitionSlotId: { in: copiedDefinitionIds } }] },
  });
  await prisma.sportLeagueCompetitionSlot.deleteMany({ where: { id: { in: copiedDefinitionIds } } });
  await prisma.sportLeagueSeasonCompetition.deleteMany({ where: { sportLeagueId: { in: testLeagueIds } } });
  await prisma.sportLeagueSeasonPhase.deleteMany({ where: { sportLeagueId: { in: testLeagueIds } } });
  // A Season's overrides restrict its delete (#2644), and a test's stated schedule must not
  // outlive the test on a seeded Season: both go, and every Season's schedule is unstated again.
  await prisma.adminOverride.deleteMany({ where: { sportLeagueSeasonId: { not: null } } });
  await prisma.sportLeagueSeason.updateMany({ where: { scheduleState: { not: null } }, data: { scheduleState: null } });
  await prisma.sportLeague.deleteMany({ where: { id: { in: testLeagueIds } } });
  await settleMigrationSeasonStatuses(prisma);

  await prisma.platformRuntimeConfig.deleteMany();
  await prisma.platformRuntimeConfigHistory.deleteMany();
  await appSettings?.refresh();
  if (userIds.length > 0) {
    await prisma.refreshToken.deleteMany({
      where: { userId: { in: userIds } },
    }).catch(() => {});
    await prisma.passwordResetToken.deleteMany({
      where: { userId: { in: userIds } },
    }).catch(() => {});
    await prisma.user.deleteMany({
      where: { id: { in: userIds } },
    }).catch(() => {});
  }
}

/**
 * A test that moves a real slot of a migration's league (the NFL rows `seedFootballWeek` uses)
 * moves its Season competition and phase through their owner (#3160). Those rows outlive the
 * test's slots, so once the slots are gone the owner moves them again, from the slots left, and
 * the next file reads the migration's own statuses. Their follow-up jobs and findings go too.
 */
async function settleMigrationSeasonStatuses(prisma: PrismaClient): Promise<void> {
  const moved = { status: { not: SeasonCompetitionStatus.SCHEDULED } };
  const competitions = await prisma.sportLeagueSeasonCompetition.findMany({ where: moved, select: { id: true } });
  const phases = await prisma.sportLeagueSeasonPhase.findMany({ where: moved, select: { id: true } });
  if (competitions.length === 0 && phases.length === 0) return;
  const statuses = integrationSeasonCompetitionStatuses();
  // Each move is a job's write, so each runs in a job's unit of work.
  for (const { id } of competitions) await asJobUnit(() => statuses.refreshCompetition(id));
  // A phase moves only with a competition of it (#3830): one whose competitions did not move is put
  // back to the status its played competitions give it, by the owner's rule.
  for (const phase of await prisma.sportLeagueSeasonPhase.findMany({
    where: moved, select: { id: true, competitions: { where: { slots: { some: { isTestData: false } } }, select: { status: true } } },
  })) {
    await prisma.sportLeagueSeasonPhase.update({ where: { id: phase.id }, data: { status: seasonPhaseStatusOf(phase.competitions.map((competition) => competition.status)) } });
  }
  await prisma.providerSyncFinding.deleteMany();
  await prisma.backgroundJob.deleteMany();
}

/** The sport league's Season Cup definition (#2036), on the test database unless given. */
export function ensureSeasonCupDefinition(sportLeagueId: string, prisma: PrismaClient = getPrisma()): Promise<string> {
  return seasonCupDefinition(prisma, sportLeagueId);
}

/**
 * What settlement needs beyond its handler map (#2670): the final box score wait's own schedule
 * door (#4529) onto the integration queue, for the reads it asks for, and the sync findings.
 */
export function integrationSettlementWiring(prisma: AppDatabase = getAppPrisma()): { jobs: BackgroundJobQueue<typeof JobStartedAs.SCHEDULE_RUN>; findings: ProviderSyncFindingService; boxScoreWait: FinalBoxScoreWaitTuning; championship: ChampionshipService } {
  return { jobs: scheduleDoorOf(integrationBackgroundJobs(prisma).queue, JobSchedule.FINAL_BOX_SCORE_WAIT), findings: integrationSyncFindings(prisma), boxScoreWait: TEST_BOX_SCORE_WAIT, championship: integrationChampionship(prisma) };
}

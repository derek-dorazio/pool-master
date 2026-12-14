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

import { COVERING_TEMPLATE_KEY } from '../support/sync-slots';
import { SYNCED_SLOT_KEY_PREFIX } from '../support/test-slots';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, type Prisma } from '@prisma/client';
import { separateRelationLoads } from '../../packages/core-api/src/core/relation-load-strategy';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK, unitOfWork, unitOfWorkClient } from '../../packages/core-api/src/core/unit-of-work';
import { PrismaUnitOfWork } from '../../packages/core-api/src/adapters/prisma-unit-of-work';
import { unitOfWorkRoutes } from '../../packages/core-api/src/plugins/unit-of-work';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import { startSmtpSinkServer, type CapturedMail, type SmtpSinkServer } from '../support/smtp-sink';
import { RecordingCdnInvalidator } from '../support/recording-cdn-invalidator';
import { statementLog } from './statement-log';
import { describeUnindexedScans, indexCheck } from './index-check';
import { disconnectPlanPrisma } from './index-plan-database';

// Plugins and modules from core-api
import { healthPlugin } from '../../packages/core-api/src/plugins/health';
import { authGuard } from '../../packages/core-api/src/plugins/auth-guard';
import { versionModule } from '../../packages/core-api/src/modules/version/routes';
import { VersionService } from '../../packages/core-api/src/modules/version/service';
import { readVersionInfo } from '../../packages/core-api/src/core/version-info';
import { readAppEnv } from '../../packages/core-api/src/core/config';
import { requestLimitPlugin } from '../../packages/core-api/src/plugins/request-limit';
import { schemaComponentsPlugin } from '../../packages/core-api/src/plugins/schema-components';
import { idPathParametersPlugin } from '../../packages/core-api/src/plugins/id-path-parameters';
import { etagPlugin } from '../../packages/core-api/src/plugins/etag-support';
import { requestReadMemo } from '../../packages/core-api/src/plugins/request-read-memo';
import { requestJobStart } from '../../packages/core-api/src/plugins/request-job-start';
import { globalErrorHandler } from '../../packages/core-api/src/core/error-handler';
import { authModule } from '../../packages/core-api/src/modules/auth/routes';
import { SignInRateLimit } from '../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { leaguesModule } from '../../packages/core-api/src/modules/leagues/routes';
import { squadsModule } from '../../packages/core-api/src/modules/squads/routes';
// #218 — the squad-owner invitation ACCEPT route lives here. It was missing from this harness,
// so no integration test could exercise the only flow that produces a squad co-owner.
import { teamInvitationsModule } from '../../packages/core-api/src/modules/team-invitations/routes';
import { invitationsModule } from '../../packages/core-api/src/modules/invitations/routes';
import { contestsModule, contestsByIdModule } from '../../packages/core-api/src/modules/contests/routes';
import { billingModule } from '../../packages/core-api/src/modules/billing/routes';
import { BILLING_SETTINGS } from '../../packages/core-api/src/modules/billing/billing-settings';
import { contestManagementModule } from '../../packages/core-api/src/modules/contest-management/routes';
import { cupsModule } from '../../packages/core-api/src/modules/cups/routes';
import { championshipModule } from '../../packages/core-api/src/modules/championship/routes';
import { historyModule } from '../../packages/core-api/src/modules/history/routes';
import { AuthService } from '../../packages/core-api/src/modules/auth/auth-service';
import { PasswordResetService } from '../../packages/core-api/src/modules/auth/password-reset-service';
import { EmailChangeUndoService } from '../../packages/core-api/src/modules/auth/email-change-undo-service';
import { PasswordChangedNotifier } from '../../packages/core-api/src/modules/auth/password-changed-notifier';
import { UserService } from '../../packages/core-api/src/modules/users/user-service';
import { PaymentHistoryService } from '../../packages/core-api/src/modules/billing/payment-history-service';
import { ContestExpansionService } from '../../packages/core-api/src/modules/billing/contest-expansion-service';
import { LeagueService } from '../../packages/core-api/src/modules/leagues/service';
import { InvitationService } from '../../packages/core-api/src/modules/leagues/invitation-service';
import { MemberService } from '../../packages/core-api/src/modules/leagues/member-service';
import { MemberDirectoryService } from '../../packages/core-api/src/modules/leagues/member-directory-service';
import { LeagueEventEmailSettingsService } from '../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueFeatureSwitchService } from '../../packages/core-api/src/modules/leagues/feature-switch-service';
import { LeagueSetupGuideService } from '../../packages/core-api/src/modules/leagues/setup-guide-service';
import { LeaguePlanService } from '../../packages/core-api/src/modules/plans/league-plan-service';
import { SquadService } from '../../packages/core-api/src/modules/squads/service';
import { SquadOwnerInvitationService } from '../../packages/core-api/src/modules/squads/owner-invitation-service';
import { HistoryService } from '../../packages/core-api/src/modules/history/service';
import { YearReviewService } from '../../packages/core-api/src/modules/history/year-review-service';
import { buildAdapters, type Adapters } from '../../packages/core-api/src/composition/adapters';
import { LeagueMembershipCache, readLeagueMembershipCacheTtlMs } from '../../packages/core-api/src/core/league-membership-cache';
import { createEventFieldCache, type EventFieldCache } from '../../packages/core-api/src/modules/events/event-field-cache';
import { createEventPageService } from '../../packages/core-api/src/modules/event-pages/wiring';
import type { EventPageService } from '../../packages/core-api/src/modules/event-pages/service';
import { createContestManagementService, createContestOfferingsReader, createContestOpeningReader } from '../../packages/core-api/src/modules/contest-management/wiring';
import { eventPagesModule } from '../../packages/core-api/src/modules/event-pages/routes';
import { contestConfigTemplatesModule } from '../../packages/core-api/src/modules/contest-config-templates/routes';
import { participantsModule } from '../../packages/core-api/src/modules/participants/routes';
import { usersModule } from '../../packages/core-api/src/modules/users/routes';
import { selectionsModule } from '../../packages/core-api/src/modules/selections/routes';
import { pickPreviewModule } from '../../packages/core-api/src/modules/selections/preview-routes';
import { eventsModule } from '../../packages/core-api/src/modules/events/routes';
import { sportsModule } from '../../packages/core-api/src/modules/sports/routes';
import { sportLeaguesModule } from '../../packages/core-api/src/modules/sport-leagues/routes';
import { championshipYearsAdminModule } from '../../packages/core-api/src/modules/championship/year-admin-routes';
import { ChampionshipYearAdminService } from '../../packages/core-api/src/modules/championship/year-admin-service';
import { PrismaChampionshipYearRepository } from '../../packages/core-api/src/adapters/prisma-championship-year-repository';
import { platformChampionshipProfilesModule, platformPointsProfilesModule, platformPricingProfilesModule, platformRatingProfilesModule, platformScoringProfilesModule, platformTierProfilesModule } from '../../packages/core-api/src/modules/profiles/routes';
import { createProfileServices } from '../../packages/core-api/src/modules/profiles/wiring';
import { platformModule } from '../../packages/core-api/src/modules/platform/routes';
import { IngestionConfigService, INGESTION_SCHEDULE_SETTINGS } from '../../packages/core-api/src/modules/platform/ingestion-config-service';
import type { EmailConfig, IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { AppSettingsService } from '../../packages/core-api/src/modules/platform/app-settings-service';
import { SETTINGS_GROUPS } from '../../packages/core-api/src/modules/platform/settings-groups';
import { PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../packages/core-api/src/modules/plans/plan-settings';
import { plansModule } from '../../packages/core-api/src/modules/plans/routes';
import { PlatformSettingsService } from '../../packages/core-api/src/modules/platform/platform-settings-service';
import {
  EMAIL_SETTINGS,
  SnsMessageVerifier,
  createEmailOutbox,
  emailEventsModule,
  readApplicationBaseUrl,
  emailUnsubscribeModule,
  emailTestModule,
  systemEmailModule,
  type EmailSender,
  type EmailService,
} from '../../packages/core-api/src/modules/email';
import { emailServiceInto } from '../support/email-service';
import { snsSigner, TEST_TOPIC_ARN } from '../support/sns-messages';
import { ingestionModule } from '../../packages/core-api/src/modules/ingestion/routes';
import { providerWebhooksModule } from '../../packages/core-api/src/modules/ingestion/provider-webhook-routes';
import { ProviderNotificationService } from '../../packages/core-api/src/modules/ingestion/provider-notifications';
import { ProviderCode, type ProviderSettings } from '@poolmaster/shared/domain';
import { TEST_BALLDONTLIE_WEBHOOK_SECRET } from '../support/balldontlie-webhooks';
import { createContestEmailJobs, createContestExpandedNotices, createContestNotices, createEntryReceipts, createLiveStandings, createMemberJoinedNotices, createSlotResettleNotices } from '../../packages/core-api/src/modules/notifications';
import { contestLiveStandingsJobHandler, sportEventLiveStandingsJobHandler } from '../../packages/core-api/src/modules/notifications/live-standings-job-handler';
import { jobHandlers, testCurrentJobStart } from '../support/in-memory-background-jobs';
import { createEventLifecycleService } from '../../packages/core-api/src/modules/events/wiring';
import type { EventLifecycleService } from '../../packages/core-api/src/modules/events/event-lifecycle-service';
import type { SportEventServices } from '../../packages/core-api/src/modules/events/wiring';
import type { SportDataProviderLookup } from '../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import { testDomainEvents } from '../support/domain-events';
import { fakeLogger } from '../support/fake-logger';
import { integrationPlanEntitlements } from './plan-entitlements';
import { createContestService, createContestSettlementService } from '../../packages/core-api/src/modules/contests/wiring';
import { settleContestJobHandler } from '../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import { rebuildLeaderboardsJobHandler } from '../../packages/core-api/src/modules/contests/leaderboard-rebuild-job-requests';
import { IngestionService } from '../../packages/core-api/src/modules/ingestion/ingestion-service';
import { EventSyncJobs } from '../../packages/core-api/src/modules/ingestion/event-sync-jobs';
import { submittedSyncRunIdsOf } from '../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { EventFeedSync, type IngestionCallbacks } from '../../packages/core-api/src/modules/ingestion/core';
import { ProviderSyncRunLedger } from '../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { ProviderRegistry } from '../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { ProviderSettingsStore } from '../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { setProviderCatalog } from '../../packages/core-api/src/adapters/provider-catalog';
import { ProviderWebhookSwitch } from '../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { providerLookupOf } from '../../packages/core-api/src/modules/ingestion/provider-lookup';
import { ProviderSettingsService } from '../../packages/core-api/src/modules/ingestion/provider-settings-service';
import { PrismaProviderSettingsRepository } from '../../packages/core-api/src/adapters/prisma-provider-settings-repository';
import {
  BackgroundJobQueue,
  BackgroundJobRunner,
  type BackgroundJobHandlers,
} from '../../packages/core-api/src/modules/background-jobs';
import {
  PrismaBackgroundJobRepository,
  PrismaLeagueRepository,
  PrismaParticipantProviderMappingRepository,
  PrismaParticipantRepository,
  PrismaLeagueChampionshipYearRepository,
  PrismaCupRepository,
  PrismaPlatformRuntimeConfigRepository,
  PrismaProviderSyncRunRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchGameRepository,
  PrismaSportLeagueRepository,
  PrismaUserRepository,
  PrismaContestLeaderboardSnapshotRepository,
} from '../../packages/core-api/src/adapters';
import { PrismaPlayerRatingRepository } from '../../packages/core-api/src/adapters/prisma-player-rating-repository';
import { PrismaGamePlayerScoreRepository } from '../../packages/core-api/src/adapters/prisma-game-player-score-repository';
import { PrismaGamePlayerStatRepository } from '../../packages/core-api/src/adapters/prisma-game-player-stat-repository';
import { GamePlayerScoreService } from '../../packages/core-api/src/modules/player-scores/game-player-score-service';
import { PlayerRatingService } from '../../packages/core-api/src/modules/player-ratings/player-rating-service';
import { ChampionshipYearCloseService } from '../../packages/core-api/src/modules/championship/year-close-service';
import { ChampionshipYearCheck } from '../../packages/core-api/src/modules/championship/year-check-service';
import { ChampionshipService } from '../../packages/core-api/src/modules/championship/service';
import { ChampionshipCalendarService } from '../../packages/core-api/src/modules/championship/calendar-service';
import { SportEventTierService } from '../../packages/core-api/src/modules/events/sport-event-tier-service';
import { writePlayerFieldRows } from '../../packages/core-api/src/modules/ingestion/persistence/player-field-rows';
import { SelectionService } from '../../packages/core-api/src/modules/selections/service';
import { PredictionService } from '../../packages/core-api/src/modules/selections/prediction-service';
import { SquaresService } from '../../packages/core-api/src/modules/selections/squares-service';
import { DrawReceipts } from '../../packages/core-api/src/modules/selections/draw-receipts';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailChangeTransaction, UserRepository } from '@poolmaster/shared/db';
import type { ContestService } from '../../packages/core-api/src/modules/contests/service';
import { ContestEntryPickService } from '../../packages/core-api/src/modules/contest-entry-picks';
import { LeaguePickerOrderReader } from '../../packages/core-api/src/modules/contest-management/picker-order';
import { ContestConfigTemplateService } from '../../packages/core-api/src/modules/contest-config-templates/service';
import { SportLeaguePageService } from '../../packages/core-api/src/modules/sport-catalog/sport-league-page';
import { SportLeagueOverviewService } from '../../packages/core-api/src/modules/sport-catalog/sport-league-overview';
import { SeasonAdminService } from '../../packages/core-api/src/modules/sport-catalog/season-admin-service';
import { SeasonSlotGamesService } from '../../packages/core-api/src/modules/events/season-slot-games-service';
import { SeasonSlotWindowService } from '../../packages/core-api/src/modules/events/season-slot-window-service';
import { ParticipantService as AppParticipantService } from '../../packages/core-api/src/modules/participants/service';
import { SeasonFirstGameRead } from '../../packages/core-api/src/modules/events/season-first-game-read';
import { LeagueEventsSync } from '../../packages/core-api/src/modules/events/league-events-sync';
import { ProviderSeasonScheduleReader } from '../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { ProviderRemapService } from '../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';
import { PrismaProviderRemapRepository } from '../../packages/core-api/src/adapters/prisma-provider-remap-repository';
import { createSportEventServices } from '../../packages/core-api/src/modules/events/wiring';
import { releaseSportEventJobHandler } from '../../packages/core-api/src/modules/events/release-sport-event-job';
import { activityModule } from '../../packages/core-api/src/modules/activity/routes';
import { syncFindingsModule } from '../../packages/core-api/src/modules/ingestion/findings/routes';
import { upcomingStartsModule } from '../../packages/core-api/src/modules/ingestion/upcoming-starts-routes';
import { UpcomingStartsService } from '../../packages/core-api/src/modules/ingestion/upcoming-starts-service';
import { PrismaUpcomingStartsReader } from '../../packages/core-api/src/adapters/prisma-upcoming-starts-reader';
import { CupCrowningService } from '../../packages/core-api/src/modules/cups/cup-crowning-service';
import { CupService } from '../../packages/core-api/src/modules/cups/service';
import { ProviderSyncFindingService } from '../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { IngestionPersistence } from '../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { resolveMappedParticipantFindingsJobHandler } from '../../packages/core-api/src/modules/ingestion/findings/mapped-participant-findings-job';
import { PrismaSlotNamePatternRepository } from '../../packages/core-api/src/adapters/prisma-slot-name-pattern-repository';
import { PrismaSlotTiebreakerRepository } from '../../packages/core-api/src/adapters/prisma-slot-tiebreaker-repository';
import { SlotTiebreakerService } from '../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { PrismaSlotStatusRepository } from '../../packages/core-api/src/adapters/prisma-slot-status-repository';
import { PrismaContestResettleRepository } from '../../packages/core-api/src/adapters/prisma-contest-resettle-repository';
import { SlotResettleService } from '../../packages/core-api/src/modules/events/slot-resettle-service';
import type { ContestSettlementService } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import { SlotStatusService } from '../../packages/core-api/src/modules/events/slot-status-service';
import { SeasonCompetitionStatusService } from '../../packages/core-api/src/modules/events/season-competition-status-service';
import { PrismaSeasonCompetitionStatusRepository } from '../../packages/core-api/src/adapters/prisma-season-competition-status-repository';
import { PrismaProviderSyncFindingRepository } from '../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { LockTimeService } from '../../packages/core-api/src/modules/events/lock-time-service';
import { ParticipantService } from '../../packages/core-api/src/modules/participants/service';
import { ActivityService } from '../../packages/core-api/src/modules/activity/activity-service';
import { customersModule } from '../../packages/core-api/src/modules/customers/routes';
import { CustomerService } from '../../packages/core-api/src/modules/customers/customer-service';
import { PrismaCustomerReader } from '../../packages/core-api/src/adapters/prisma-customer-reader';
import { NO_SETTLE_JOBS } from '../support/event-settlement';
import { buildTestFastify } from '../support/test-fastify';
import { endOfAnswer } from '../support/job-answers';
import type { BackgroundJobAnswer, BackgroundJobEnd } from '../../packages/core-api/src/modules/background-jobs/background-job-outcome';

const JWT_SECRET = 'poolmaster-dev-secret-change-in-production';
const INTEGRATION_TEST_EMAIL_DOMAIN = '@integration.test';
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
let appPrisma: PrismaClient;
let integrationSmtpServer: SmtpSinkServer | undefined;
let emailSender: EmailSender | undefined;
let previousMailEnv: Partial<Record<MailEnvironmentKey, string | undefined>> | undefined;

const MAIL_ENVIRONMENT_KEYS = [
  'EMAIL_PROVIDER',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_FROM',
  'SMTP_USERNAME',
  'SMTP_PASSWORD',
] as const;
type MailEnvironmentKey = (typeof MAIL_ENVIRONMENT_KEYS)[number];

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
let backgroundJobsHeld = false;

/**
 * A job queue over the real job table, and the runner it wakes, as index.ts wires them but with
 * no poll timer: a queued job wakes the runner. `runWith` binds the handlers, which usually need
 * the service the queue was handed to.
 */
/** Every adapter, as the app's composition root builds them, over the test client. */
/** The test process's one league membership cache, as index.ts builds the app's: the test app and every adapter a test builds share it. */
export const leagueMembershipCache = new LeagueMembershipCache(readLeagueMembershipCacheTtlMs(process.env), () => new Date());
/** The event field cache every integration service and route reads through, as index.ts builds one for the app. */
export const integrationEventFieldCache = createEventFieldCache(process.env);

export function integrationAdapters(prisma: PrismaClient = getAppPrisma()): Adapters {
  return buildAdapters(prisma, { leagueMembershipCache });
}

/**
 * Runs `work` as a write route runs its handler: in one unit of work, which commits when `work`
 * returns and rolls back when it throws. A test that calls a service directly wraps the call in
 * this wherever the service's writes must land together or its row locks must hold, because a
 * service opens no transaction of its own (#3004): its caller's unit of work is the transaction.
 */
export function asWriteRoute<Result>(work: () => Promise<Result>, prisma: PrismaClient = getAppPrisma()): Promise<Result> {
  return unitOfWork(prisma, work, ROUTE_UNIT_OF_WORK);
}

/** The methods of a service that answer a promise: the ones a route awaits. */
type AsyncMethodsOf<Service> = {
  [Name in keyof Service as Service[Name] extends (...args: never[]) => Promise<unknown> ? Name : never]: Service[Name];
};

/**
 * `service` as write routes call it: every method call is one unit of work (`asWriteRoute`). Only
 * the methods that answer a promise are offered; a test calls any other on the service itself.
 */
export function asWriteRouteCalls<Service extends object>(service: Service, prisma: PrismaClient = getAppPrisma()): AsyncMethodsOf<Service> {
  return new Proxy(service, {
    get(target, name): unknown {
      const method: unknown = Reflect.get(target, name, target);
      if (typeof method !== 'function') return method;
      return (...args: unknown[]) => asWriteRoute(async () => Reflect.apply(method, target, args) as unknown, prisma);
    },
  });
}

/** The one pick write path as write routes and jobs call it: each call is one unit of work. */
export function integrationPickWrites(prisma: PrismaClient = getAppPrisma()): AsyncMethodsOf<ContestEntryPickService> {
  return asWriteRouteCalls(new ContestEntryPickService(integrationAdapters(prisma).contestEntryPickWriter), prisma);
}

/** What `integrationAccountServices` takes from the test: where email goes, and any clock it sets. */
export interface IntegrationAccountWiring {
  email: EmailService;
  appBaseUrl: string;
  now: () => Date;
  /** The email-change undo service's own clock, for a test that moves only the undo's time. */
  undoNow: () => Date;
  emailChanges: EmailChangeTransaction;
  users: UserRepository;
  logger: FastifyBaseLogger;
}

/** The sign-in, password reset, email-change undo and user services, as index.ts builds them (#3004). */
export function integrationAccountServices(prisma: PrismaClient, wiring: Pick<IntegrationAccountWiring, 'email' | 'appBaseUrl'> & Partial<IntegrationAccountWiring>) {
  const adapters = integrationAdapters(prisma);
  const now = wiring.now ?? (() => new Date());
  const users = wiring.users ?? adapters.users;
  const { email, appBaseUrl, logger } = wiring;
  const authService = new AuthService(users, adapters.refreshTokens, adapters.userCredentials, now, logger);
  const passwordResetService = new PasswordResetService({
    now,
    users,
    userCredentials: adapters.userCredentials,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
    email,
    appBaseUrl,
    ...(logger && { logger }),
  });
  const emailChangeUndoService = new EmailChangeUndoService({
    now: wiring.undoNow ?? now,
    users,
    userCredentials: adapters.userCredentials,
    emailChangeUndoTokens: adapters.emailChangeUndoTokens,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
    emailChanges: wiring.emailChanges ?? adapters.emailChangeTransaction,
    email,
    appBaseUrl,
    ...(logger && { logger }),
  });
  const userService = new UserService(
    users,
    adapters.userCredentials,
    adapters.refreshTokens,
    adapters.passwordResetTokens,
    new PasswordChangedNotifier(users, email, appBaseUrl, logger),
    emailChangeUndoService,
    passwordResetService,
    now, logger,
  );
  return { authService, passwordResetService, emailChangeUndoService, userService };
}

/** The app's one tier service, as index.ts builds it (#3004). */
export function integrationTiers(prisma: PrismaClient = getAppPrisma(), now: () => Date = () => new Date()): SportEventTierService {
  const adapters = integrationAdapters(prisma);
  return new SportEventTierService({
    now,
    sportEvents: adapters.sportEvents,
    tiers: adapters.sportEventSlotTiers,
    valuations: adapters.sportEventSlotParticipantValuations,
    field: adapters.sportEventParticipants,
    matches: adapters.sportEventRoundMatches,
    participants: adapters.participants,
    ratings: adapters.playerRatings,
    platformTierProfiles: adapters.platformTierProfiles,
    platformPricingProfiles: adapters.platformPricingProfiles,
  });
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
export function integrationContestService(prisma: PrismaClient = getAppPrisma(), wiring: Omit<IntegrationSelectionWiring, 'domainEvents'> = {}): ContestService {
  return createContestService(integrationAdapters(prisma), wiring.logger ?? fakeLogger(), {
    fieldCache: integrationEventFieldCache,
    planEntitlements: wiring.planEntitlements ?? integrationPlanEntitlements(prisma),
    tiers: integrationTiers(prisma),
    ...(wiring.email && { email: wiring.email }),
    ...(wiring.appBaseUrl !== undefined && { appBaseUrl: wiring.appBaseUrl }),
  });
}

const integrationEntryReceipts = (prisma: PrismaClient, wiring: IntegrationSelectionWiring) => (wiring.email
  ? createEntryReceipts(integrationAdapters(prisma), { email: wiring.email, appBaseUrl: wiring.appBaseUrl ?? readApplicationBaseUrl(process.env), ...(wiring.logger && { logger: wiring.logger }) })
  : undefined);

/** The selection service (#324), as index.ts builds it. */
export function integrationSelectionService(prisma: PrismaClient, wiring: IntegrationSelectionWiring): SelectionService {
  const adapters = integrationAdapters(prisma);
  const logger = wiring.logger ?? fakeLogger();
  return new SelectionService({
    now: () => new Date(),
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    picks: adapters.contestEntryPicks,
    pickWrites: new ContestEntryPickService(integrationAdapters(prisma).contestEntryPickWriter, logger),
    tiers: integrationTiers(prisma),
    sportEvents: adapters.sportEvents,
    matches: adapters.sportEventRoundMatches,
    entryReceipts: integrationContestService(prisma, wiring),
    domainEvents: wiring.domainEvents,
    logger,
  });
}

/** The draw receipts sweep and handler (#1171, #2853), as index.ts builds them. */
export function integrationDrawReceipts(prisma: PrismaClient, wiring: IntegrationSelectionWiring & { jobs: BackgroundJobQueue }): DrawReceipts {
  return new DrawReceipts({ contests: integrationAdapters(prisma).contests, selections: integrationSelectionService(prisma, wiring), jobs: wiring.jobs, logger: wiring.logger ?? fakeLogger() });
}

/** The prediction service (#716), as index.ts builds it. */
export function integrationPredictionService(prisma: PrismaClient, wiring: IntegrationSelectionWiring): PredictionService {
  const adapters = integrationAdapters(prisma);
  const receipts = integrationEntryReceipts(prisma, wiring);
  return new PredictionService({
    now: () => new Date(),
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    squadMemberships: adapters.squadMemberships,
    sportEvents: adapters.sportEvents,
    matches: adapters.sportEventRoundMatches,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    predictions: adapters.contestEntryRoundMatchPredictions,
    seats: adapters.bracketSeats,
    polls: adapters.pollRanks,
    ...(receipts && { receipts }),
    domainEvents: wiring.domainEvents,
    logger: wiring.logger ?? fakeLogger(),
  });
}

/** The squares service (#1760), as index.ts builds it. */
export function integrationSquaresService(prisma: PrismaClient, wiring: Omit<IntegrationSelectionWiring, 'domainEvents'> = {}): SquaresService {
  const adapters = integrationAdapters(prisma);
  const receipts = integrationEntryReceipts(prisma, { ...wiring, domainEvents: testDomainEvents() });
  return new SquaresService({
    now: () => new Date(),
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    sportEvents: adapters.sportEvents,
    matches: adapters.sportEventRoundMatches,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    squares: adapters.squares,
    standings: adapters.contestEntryStandings,
    ...(receipts && { receipts }),
    logger: wiring.logger ?? fakeLogger(),
  });
}

/** What a contest can be made of now (#2020), the commissioner notices' read, as index.ts gives it. */
export function integrationOfferings(prisma: PrismaClient = getAppPrisma()) {
  return createContestOfferingsReader(integrationAdapters(prisma));
}

/** The event field writes a field service makes (#2026), as index.ts gives them. */
export function integrationPlayerFieldRows(domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>, prisma: PrismaClient = getAppPrisma()) {
  return (input: Parameters<typeof writePlayerFieldRows>[1]) => writePlayerFieldRows(prisma, input, domainEvents);
}

/** The services the events routes are given, as index.ts builds them (#3004). */
export function integrationEventsModuleServices(
  prisma: PrismaClient,
  wiring: { providerRegistry: ProviderRegistry; webhookProviderIds: () => readonly string[]; domainEvents: DomainEvents; sportEventServices?: SportEventServices },
) {
  const adapters = integrationAdapters(prisma);
  return {
    sportEventServices: wiring.sportEventServices ?? integrationSportEventServices(prisma),
    sportLeaguePageService: new SportLeaguePageService({ now: () => new Date(), reader: adapters.sportLeaguePages, webhookProviderIds: wiring.webhookProviderIds }),
    seasonSlotGamesService: new SeasonSlotGamesService({ seasons: adapters.sportLeagueSeasons, seasonSchedule: new ProviderSeasonScheduleReader(prisma, wiring.providerRegistry), findings: adapters.providerSyncFindings }),
    seasonSlotWindowService: new SeasonSlotWindowService({ seasons: adapters.sportLeagueSeasons, domainEvents: wiring.domainEvents }),
  };
}

/** The participants routes' service, as index.ts builds it (#3004). */
export function integrationParticipantService(prisma: PrismaClient, domainEvents: DomainEvents, logger: FastifyBaseLogger = fakeLogger()): AppParticipantService {
  const adapters = integrationAdapters(prisma);
  return new AppParticipantService(adapters.participants, adapters.participantProviderMappings, domainEvents, () => new Date(), logger);
}

/** The email outbox's ports and unit of work, as index.ts gives them (#3004). */
export function integrationEmailOutboxDeps(prisma: PrismaClient = getAppPrisma()) {
  return { ports: integrationAdapters(prisma), unitOfWork: new PrismaUnitOfWork(prisma, ROUTE_UNIT_OF_WORK) };
}

/** A league's championship standings (#863), as index.ts builds them. */
export function integrationChampionship(prisma: PrismaClient = getAppPrisma()): ChampionshipService {
  const adapters = integrationAdapters(prisma);
  return new ChampionshipService({
    finishes: adapters.championships,
    leagues: adapters.leagues,
    squads: adapters.squads,
    closedYears: adapters.leagueChampionshipYears,
    pointsProfiles: adapters.pointsProfiles,
    championshipProfiles: adapters.championshipProfiles,
  });
}

/** The event page service, as index.ts wires it. */
export function integrationEventPages(prisma: PrismaClient = getAppPrisma(), adapters: Adapters = integrationAdapters(prisma)): EventPageService {
  return createEventPageService({
    now: () => new Date(),
    pages: adapters.eventPages,
    openingReader: () => createContestOpeningReader(integrationAdapters(prisma)),
    clutchCardOffering: adapters.clutchCardOfferings,
    polls: adapters.pollRanks,
    scoringProfiles: adapters.platformScoringProfiles,
  });
}

export function integrationBackgroundJobs(prisma: PrismaClient = getAppPrisma()): {
  queue: BackgroundJobQueue;
  runWith: (handlers: Partial<BackgroundJobHandlers>, abandonedRuns?: Pick<ProviderSyncRunLedger, 'failAbandonedRunsOfJob'>) => BackgroundJobRunner;
} {
  const repository = new PrismaBackgroundJobRepository(prisma);
  const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: repository, currentStart: testCurrentJobStart });
  return {
    queue,
    // A job given up after its leases kept lapsing fails the sync runs it left in progress (#1828).
    runWith(handlers, abandonedRuns = new ProviderSyncRunLedger(new PrismaProviderSyncRunRepository(prisma), () => new Date())) {
      // A real unit of work, as index.ts wires it: a handler that throws rolls its writes back.
      const runner = new BackgroundJobRunner({ now: () => new Date(),
        unitOfWork: new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK),
        jobs: repository,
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
export function integrationEventLifecycle(prisma: PrismaClient = getAppPrisma(), now?: () => Date): EventLifecycleService {
  const { queue } = integrationBackgroundJobs(prisma);
  const lifecycle = createEventLifecycleService(integrationAdapters(prisma), { domainEvents: testDomainEvents({ queue }), ...NO_SETTLE_JOBS, findings: integrationSyncFindings(prisma), goLiveJobs: queue, now: now ?? (() => new Date()) });
  // The go-live job, called directly, ends as the runner ends it: its next run is written to the job table.
  const answerGoLive = lifecycle.activateEventContests.bind(lifecycle);
  lifecycle.activateEventContests = (payload) => endJobAnswer(answerGoLive(payload));
  return lifecycle;
}

/**
 * A job handler's answer, ended as the app's runner ends it (#3152): the jobs it queues are
 * written to the job table, and its end is told how many were. For a test that calls a handler
 * directly rather than through the runner.
 */
export async function endJobAnswer(answer: Promise<BackgroundJobAnswer>): Promise<BackgroundJobEnd> {
  const jobs = new PrismaBackgroundJobRepository(getAppPrisma());
  return endOfAnswer(await answer, (requests) => jobs.enqueueAll(requests));
}

/**
 * A root admin's Re-settle of a slot (18.B), as index.ts wires it: over the app's one settlement
 * and the sync findings, its jobs on the integration queue.
 */
export function integrationSlotResettles(
  prisma: PrismaClient = getAppPrisma(),
  wiring: { settlement?: ContestSettlementService; domainEvents?: DomainEvents; email?: EmailService } = {},
): SlotResettleService {
  const jobs = integrationBackgroundJobs(prisma).queue;
  const domainEvents = wiring.domainEvents ?? testDomainEvents({ queue: jobs });
  return new SlotResettleService({
    now: () => new Date(),
    slots: new PrismaSlotStatusRepository(prisma),
    resettles: new PrismaContestResettleRepository(prisma),
    settlement: wiring.settlement ?? createContestSettlementService(integrationAdapters(prisma), undefined, { domainEvents, ...integrationSettlementWiring(prisma) }),
    findings: integrationSyncFindings(prisma),
    domainEvents,
    jobs,
    sportEvents: new PrismaSportEventRepository(prisma),
    notices: createSlotResettleNotices(integrationAdapters(prisma), { email: wiring.email ?? emailServiceInto(), appBaseUrl: readApplicationBaseUrl(process.env) }),
  });
}

/**
 * The slot status service (#2013) as index.ts builds it: the refresh jobs' and a root admin's slot
 * status, over the event lifecycle and the sync findings.
 */
export function integrationSlotStatuses(
  prisma: PrismaClient = getAppPrisma(),
  wiring: { eventLifecycle?: EventLifecycleService; domainEvents?: DomainEvents } = {},
): SlotStatusService {
  return new SlotStatusService({
    now: () => new Date(),
    slots: new PrismaSlotStatusRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    eventLifecycle: wiring.eventLifecycle ?? integrationEventLifecycle(prisma),
    domainEvents: wiring.domainEvents ?? testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue }),
    findings: integrationSyncFindings(prisma),
    locks: integrationLockTimes(prisma),
  });
}

/** The lock time service (#3077) as index.ts builds it: the one writer of slot and Game locks. */
export function integrationLockTimes(prisma: PrismaClient = getAppPrisma()): LockTimeService {
  return new LockTimeService({ seasons: new PrismaSportLeagueSeasonRepository(prisma), domainEvents: testDomainEvents(), now: () => new Date() });
}

/**
 * The Season competition and phase status service (#2158) as index.ts builds it: its moves'
 * follow-up jobs on the integration queue, its champion findings through the sync findings.
 */
export function integrationSeasonCompetitionStatuses(
  prisma: PrismaClient = getAppPrisma(),
  wiring: { domainEvents?: DomainEvents } = {},
): SeasonCompetitionStatusService {
  return new SeasonCompetitionStatusService({
    statuses: new PrismaSeasonCompetitionStatusRepository(prisma),
    domainEvents: wiring.domainEvents ?? testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue }),
    findings: integrationSyncFindings(prisma),
  });
}

/** EMAIL_CONFIG's defaults, for event services a test builds with no settings of its own (#1735). */
export const integrationEmailConfig = (): EmailConfig => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });

/** The event services over `integrationEventLifecycle`, for a test of the services themselves. */
export function integrationSportEventServices(prisma: PrismaClient = getAppPrisma(), providers?: SportDataProviderLookup): SportEventServices {
  const domainEvents = testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue });
  return createSportEventServices(integrationAdapters(prisma), undefined, integrationTiers(prisma), integrationEventLifecycle(prisma), domainEvents, integrationSyncFindings(prisma), integrationEmailConfig, providers, new ProviderSeasonScheduleReader(prisma), (input) => writePlayerFieldRows(prisma, input, domainEvents), integrationEventFieldCache);
}

/**
 * The Provider rows as the app wires them (#1997): the store read once, BALLDONTLIE's webhook
 * switch with the test secret, the lookup a sport league's sync is checked against, and the
 * Providers page's saves. No adapter is built from the rows: a test registers its own providers.
 */
export async function integrationProviderSettings(prisma: PrismaClient, registry: ProviderRegistry) {
  const repository = new PrismaProviderSettingsRepository(prisma);
  const store = new ProviderSettingsStore(repository);
  await store.load();
  const webhooks = new ProviderWebhookSwitch(store, { [ProviderCode.BALLDONTLIE]: TEST_BALLDONTLIE_WEBHOOK_SECRET });
  return {
    store,
    webhooks,
    webhookProviderIds: () => webhooks.onProviderIds(),
    providers: providerLookupOf(store, registry),
    settingsService: new ProviderSettingsService({ repository, store, webhooks }),
  };
}

/**
 * The sync findings service (#1999) as index.ts builds it, over the Provider rows the store holds;
 * by default a fresh read of them, as a live-score write's tests pass it.
 */
/** The events sync's Season team writer (#2182, 10h.2c.3), as index.ts wires it. */
export function integrationSeasonTeams(prisma: PrismaClient = getAppPrisma(), findings: ProviderSyncFindingService = integrationSyncFindings(prisma)): IngestionPersistence {
  return new IngestionPersistence(prisma, testDomainEvents(), () => new Date(), undefined, undefined, undefined, findings);
}

export function integrationSyncFindings(
  prisma: PrismaClient = getAppPrisma(),
  providers: { all(): readonly ProviderSettings[] } = sharedProviderSettings ?? { all: () => [] },
  /** The clock a test's sync runs on, so a resolve by the run's start compares like with like. */
  now?: () => Date,
): ProviderSyncFindingService {
  const jobs = new BackgroundJobQueue({ now: () => new Date(), jobs: new PrismaBackgroundJobRepository(prisma), currentStart: testCurrentJobStart });
  return new ProviderSyncFindingService({
    now: () => new Date(),
    ...(now !== undefined && { now }),
    repository: new PrismaProviderSyncFindingRepository(prisma),
    providers,
    participants: new ParticipantService(new PrismaParticipantRepository(prisma), new PrismaParticipantProviderMappingRepository(prisma), testDomainEvents(), () => new Date()),
    slotNamePatterns: new PrismaSlotNamePatternRepository(prisma),
    jobs,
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
    prisma?: PrismaClient;
    schedule?: { getConfig(): Promise<IngestionScheduleConfig> };
    /** The sync findings each run's outcome checks, as index.ts gives the ledger; none by default. */
    findings?: Pick<ProviderSyncFindingService, 'checkEvent' | 'checkRunOutcome'>;
  } = {},
): EventSyncJobs {
  const prisma = options.prisma ?? getAppPrisma();
  const syncRuns = new PrismaProviderSyncRunRepository(prisma);
  return new EventSyncJobs({
    now: () => new Date(),
    sportEvents: new PrismaSportEventRepository(prisma),
    feeds: new EventFeedSync(registry, callbacks, () => new Date()),
    syncRuns,
    syncRunLedger: new ProviderSyncRunLedger(syncRuns, () => new Date(), undefined, options.findings),
    registry,
    schedule: options.schedule ?? { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults(process.env)) },
  });
}

/** The shared app's Provider rows, once it is built. */
let sharedProviderSettings: { all(): readonly ProviderSettings[] } | undefined;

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
export function getAppPrisma(): PrismaClient {
  return appPrisma;
}

/** Build the Fastify app with real plugins and modules (no background jobs), on `prisma`. */
async function buildTestApp(prisma: PrismaClient): Promise<FastifyInstance> {
  const testApp = buildTestFastify();


  // Core plugins. Each request shares its point reads, as the API's do (#1355).
  testApp.register(requestReadMemo);
  testApp.register(requestJobStart);
  testApp.register(unitOfWorkRoutes, { prisma });
  // Before every route, as in index.ts: each id in a route path is a UUID (#2863).
  testApp.register(idPathParametersPlugin);
  // The shared DTO components on the root, as in index.ts, before any route refers to them.
  testApp.register(schemaComponentsPlugin);
  testApp.register(authGuard);
  testApp.register(requestLimitPlugin);
  testApp.register(healthPlugin);
  // Both version routes, as in index.ts, so every route the spec documents is served (#3161).
  const versionService = new VersionService(readVersionInfo(), readAppEnv(), process.version);
  testApp.register(versionModule, { prefix: '/version', operationId: 'getRootVersion', versionService });
  testApp.register(versionModule, { prefix: '/api/v1/version', operationId: 'getVersion', versionService });
  testApp.register(etagPlugin, { now: () => new Date() });
  testApp.setErrorHandler(globalErrorHandler);

  // The ingestion, platform and mail services index.ts builds, without the background scheduler.
  const runtimeConfigRepository = new PrismaPlatformRuntimeConfigRepository(prisma);
  const settings = new AppSettingsService({
    repository: runtimeConfigRepository,
    groups: SETTINGS_GROUPS,
    env: process.env,
  });
  await settings.load();
  appSettings = settings;
  // The Provider rows (#1997), read once as the app reads them when it is ready; BALLDONTLIE's
  // webhooks are signed with the test secret. No adapter is built from them: a test registers
  // the providers it needs.
  const {
    store: providerSettings, webhooks: providerWebhooks, webhookProviderIds, providers, settingsService: providerSettingsService,
  } = await integrationProviderSettings(prisma, providerRegistry);
  // The rows sport league and event reads name their sync provider from, as index.ts sets them (#2063).
  setProviderCatalog(providerSettings);
  // The one reader of PLAN_CONFIG, as in index.ts: the outbox and the routes share it.
  const planEntitlements = new PlanEntitlementsService({
    leagues: new PrismaLeagueRepository(prisma),
    readConfig: () => settings.get(PLAN_SETTINGS),
  });
  // The outbox's sender has no timer here: a queued email wakes it, as in the app, and
  // deliverQueuedIntegrationEmail() waits for it to reach the sink.
  const outbox = createEmailOutbox({
    ...integrationEmailOutboxDeps(prisma),
    readConfig: () => settings.get(EMAIL_SETTINGS),
    planEntitlements,
    env: process.env,
  });
  const { email } = outbox;
  emailSender = outbox.sender;
  // The job runner has no timer here: a queued job wakes it, as in the app, unless a test holds it.
  const backgroundJobs = integrationBackgroundJobs(prisma);
  const memberJoined = createMemberJoinedNotices(integrationAdapters(prisma), {
    email,
    jobs: backgroundJobs.queue,
    readConfig: () => settings.get(EMAIL_SETTINGS),
    appBaseUrl: readApplicationBaseUrl(process.env),
    logger: testApp.log,
  });
  // An event's status change and a game's result start and settle its contests, and queue their
  // emails as jobs, as in index.ts.
  // The adapters and the services, each built once as index.ts builds them (#3004).
  const adapters = integrationAdapters(prisma);
  const tiers = integrationTiers(prisma);
  const contestNotices = createContestNotices(adapters, { email, jobs: backgroundJobs.queue, appBaseUrl: readApplicationBaseUrl(process.env), logger: testApp.log, tiers });
  const contestEmailJobs = createContestEmailJobs(adapters, { notices: contestNotices, logger: testApp.log });
  const contestService = createContestService(adapters, testApp.log, { planEntitlements, tiers, email, appBaseUrl: readApplicationBaseUrl(process.env), fieldCache: integrationEventFieldCache });
  const championshipService = integrationChampionship(prisma);
  const championshipCalendarService = new ChampionshipCalendarService({ now: () => new Date(), years: adapters.leagueChampionshipYears, settleSeasons: adapters.championshipYears, cups: adapters.cups, planEntitlements });
  const cupService = new CupService({
    now: () => new Date(),
    cups: adapters.cups,
    leagues: adapters.leagues,
    pointsProfiles: adapters.pointsProfiles,
    liveContests: contestService,
    squads: adapters.squads,
    sportLeagues: adapters.sportLeagues,
    logger: testApp.log,
  });
  const historyService = new HistoryService({
    finishes: adapters.championships,
    squads: adapters.squads,
    leagues: adapters.leagues,
    championship: championshipService,
    cups: cupService,
    closedYears: adapters.leagueChampionshipYears,
    contests: adapters.contests,
    now: () => new Date(),
    logger: testApp.log,
  });
  const eventPageService = integrationEventPages(prisma, adapters);
  // The account, league, team and invitation services, as index.ts builds them (#3004).
  const now = () => new Date();
  const appBaseUrl = readApplicationBaseUrl(process.env);
  const { authService, passwordResetService, emailChangeUndoService, userService } = integrationAccountServices(prisma, { email, appBaseUrl, now, logger: testApp.log });
  const paymentHistoryService = new PaymentHistoryService({ payments: adapters.leaguePayments, logger: testApp.log });
  const leagueService = new LeagueService({ now, membershipCache: leagueMembershipCache,
    leagues: adapters.leagues,
    memberships: adapters.leagueMemberships,
    joins: adapters.leagueJoinTransaction,
    users: adapters.users,
    pointsProfiles: adapters.pointsProfiles,
    championshipProfiles: adapters.championshipProfiles,
    cupSettings: adapters.leagueCupSettingsTransaction,
    contests: adapters.contests,
    logger: testApp.log,
  });
  const invitationService = new InvitationService({ now,
    invitations: adapters.leagueInvitations,
    memberships: adapters.leagueMemberships,
    leagues: adapters.leagues,
    joins: adapters.leagueJoinTransaction,
    users: adapters.users,
    contests: adapters.contests,
    memberJoined,
    squadMemberships: adapters.squadMemberships,
    logger: testApp.log,
    email,
    invitationEmails: adapters.invitationEmailTransaction,
    appBaseUrl,
  });
  const memberService = new MemberService({
    leagueMemberships: adapters.leagueMemberships,
    membershipTransaction: adapters.membershipTransaction,
    logger: testApp.log,
  });
  const memberDirectoryService = new MemberDirectoryService(adapters.leagueMemberships, adapters.users);
  const leaguePlanService = new LeaguePlanService({ now, leagues: adapters.leagues, planEntitlements, logger: testApp.log });
  const leagueEventEmailSettingsService = new LeagueEventEmailSettingsService({
    leagues: adapters.leagues,
    favorites: adapters.leagueFavoriteSportLeagues,
    sportLeagues: adapters.sportLeagues,
    logger: testApp.log,
  });
  const leagueFeatureSwitchService = new LeagueFeatureSwitchService({ now,
    leagues: adapters.leagues,
    switches: adapters.leagueFeatureSwitches,
    logger: testApp.log,
  });
  const leagueSetupGuideService = new LeagueSetupGuideService({ now,
    guides: adapters.leagueSetupGuides,
    logger: testApp.log,
  });
  const squadService = new SquadService({ now,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    leagueMemberships: adapters.leagueMemberships,
    users: adapters.users,
    standings: adapters.contestEntryStandings,
    membershipTransaction: adapters.membershipTransaction,
    logger: testApp.log,
  });
  const squadOwnerInvitationService = new SquadOwnerInvitationService({ now,
    squadOwnerInvitations: adapters.squadOwnerInvitations,
    leagueMemberships: adapters.leagueMemberships,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    users: adapters.users,
    leagues: adapters.leagues,
    membershipTransaction: adapters.membershipTransaction,
    email,
    memberJoined,
    appBaseUrl,
    logger: testApp.log,
  });
  const contestExpansionService = new ContestExpansionService({
    contests: adapters.contests,
    leagues: adapters.leagues,
    expansions: adapters.contestExpansions,
    planEntitlements,
    entryWindow: contestService,
    readConfig: () => settings.get(BILLING_SETTINGS),
    expanded: createContestExpandedNotices(integrationAdapters(prisma), { email, appBaseUrl, logger: testApp.log }),
    logger: testApp.log,
  });
  // What follows each change (#1946), as in index.ts.
  const domainEvents = new DomainEvents({ queue: backgroundJobs.queue, sportEventChanged: contestNotices });
  const contestSettlement = createContestSettlementService(adapters, testApp.log, { domainEvents, fieldCache: integrationEventFieldCache, jobs: backgroundJobs.queue, findings: integrationSyncFindings(prisma), championship: championshipService });
  const eventLifecycleService = createEventLifecycleService(integrationAdapters(prisma), { now: () => new Date(),
    domainEvents,
    logger: testApp.log,
    contestSettlement,
    jobs: backgroundJobs.queue,
    findings: integrationSyncFindings(prisma, providerSettings),
    goLiveJobs: backgroundJobs.queue,
  });
  // The app's event services, as index.ts wires them: the event sync's, and the automatic release job's (#1823).
  const sportEventServices = createSportEventServices(adapters, testApp.log, tiers, eventLifecycleService, domainEvents, integrationSyncFindings(prisma, providerSettings), integrationEmailConfig, providers, new ProviderSeasonScheduleReader(prisma, providerRegistry), (input) => writePlayerFieldRows(prisma, input, domainEvents), integrationEventFieldCache);
  const appSportEvents = sportEventServices.sportEvents;
  const ingestionConfigService = new IngestionConfigService(settings);
  const platformSettingsService = new PlatformSettingsService({
    settings,
    runtimeConfigs: runtimeConfigRepository,
    users: new PrismaUserRepository(prisma),
    domainEvents,
  });
  const ingestionService = new IngestionService({
    now: () => new Date(),
    registry: providerRegistry,
    sportEvents: new PrismaSportEventRepository(prisma),
    syncRuns: new PrismaProviderSyncRunRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    providerSettings,
    webhooks: providerWebhooks,
    jobHistory: new PrismaBackgroundJobRepository(prisma),
    jobs: backgroundJobs.queue,
  });
  // A sport league's events sync (#1819), its Sync now and its job, as index.ts wires them.
  const providerSyncRuns = new PrismaProviderSyncRunRepository(prisma);
  const providerSyncRunLedger = new ProviderSyncRunLedger(providerSyncRuns, () => new Date(), undefined, integrationSyncFindings(prisma, providerSettings));
  const leagueEventsSync = new LeagueEventsSync({
    now: () => new Date(),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    seasonSchedule: new ProviderSeasonScheduleReader(prisma, providerRegistry),
    firstGames: new SeasonFirstGameRead({
      now: () => new Date(),
      seasons: new PrismaSportLeagueSeasonRepository(prisma),
      schedule: new ProviderSeasonScheduleReader(prisma, providerRegistry),
      findings: integrationSyncFindings(prisma, providerSettings),
    }),
    ratingWindow: new PlayerRatingService({ now: () => new Date(), ratings: new PrismaPlayerRatingRepository(prisma), domainEvents, findings: integrationSyncFindings(prisma, providerSettings) }),
    slotStatuses: integrationSlotStatuses(prisma),
    sportEvents: appSportEvents,
    findings: integrationSyncFindings(prisma, providerSettings),
    seasonTeams: integrationSeasonTeams(prisma, integrationSyncFindings(prisma, providerSettings)),
    runLedger: providerSyncRunLedger,
    jobs: backgroundJobs.queue,
  });
  // The year-end job (#2021, #2666), as index.ts wires it.
  const championshipYears = new ChampionshipYearCloseService({ now: () => new Date(), years: new PrismaLeagueChampionshipYearRepository(prisma), standings: championshipService, domainEvents, logger: testApp.log });
  // The check of one due championship year (#2922), as index.ts wires it.
  const championshipYearCheck = new ChampionshipYearCheck({
    now: () => new Date(),
    years: new PrismaChampionshipYearRepository(prisma),
    jobs: backgroundJobs.queue,
    findings: integrationSyncFindings(prisma, providerSettings),
    logger: testApp.log,
  });
  // The closed year's review (#2666), as index.ts wires it.
  const yearReviews = new YearReviewService({
    history: historyService,
    leagues: adapters.leagues,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    users: adapters.users,
    appBaseUrl: readApplicationBaseUrl(process.env),
    email,
    planEntitlements,
    logger: testApp.log,
  });
  // Cups crowning on their own (#2036), and a correction to a crowned cup's contest raising a finding, as index.ts wires them.
  const cupCrowning = new CupCrowningService({
    now: () => new Date(),
    cups: new PrismaCupRepository(prisma),
    standings: cupService,
    findings: integrationSyncFindings(prisma, providerSettings),
    jobs: backgroundJobs.queue,
    logger: testApp.log,
  });
  // A root admin's slot action (#2013) over the app's own lifecycle and follow-ups, as index.ts wires it.
  const slotStatuses = integrationSlotStatuses(prisma, { eventLifecycle: eventLifecycleService, domainEvents });
  // A root admin's Re-settle of a slot (18.B) and its two jobs, through the one settlement, as index.ts wires it.
  const slotResettles = integrationSlotResettles(prisma, { settlement: contestSettlement, domainEvents, email });
  // Season competition and phase status (#2158), as index.ts wires it.
  const seasonCompetitionStatuses = integrationSeasonCompetitionStatuses(prisma, { domainEvents });
  // Players' composite Game scores, written as a box score write queues them (#2027), as index.ts wires it.
  const gamePlayerScores = new GamePlayerScoreService({ now: () => new Date(), scores: new PrismaGamePlayerScoreRepository(prisma), stats: new PrismaGamePlayerStatRepository(prisma), domainEvents });
  // Live standings (#2849): a results write's event job queues each live contest's check, as index.ts wires it.
  const liveStandings = createLiveStandings(integrationAdapters(prisma), { fieldCache: integrationEventFieldCache, email, jobs: backgroundJobs.queue, readConfig: () => settings.get(EMAIL_SETTINGS), appBaseUrl: readApplicationBaseUrl(process.env), logger: testApp.log, planEntitlements, leaderboards: contestService });
  const runner = backgroundJobs.runWith({
    SYNC_LEAGUE_EVENTS: (payload, context) => leagueEventsSync.run(payload, context),
    // Each new or moved event's locks (#3077, #3078), as index.ts wires it.
    REFRESH_EVENT_LOCKS: (payload) => integrationLockTimes(prisma).refreshEventLocks(payload.sportEventId),
    SPORT_EVENT_LIVE_STANDINGS: sportEventLiveStandingsJobHandler(liveStandings, () => new Date()),
    CONTEST_LIVE_STANDINGS: contestLiveStandingsJobHandler(liveStandings, () => new Date()),
    CONTEST_STARTED_EMAILS: (payload) => contestEmailJobs.contestStarted(payload),
    CONTEST_SETTLED_EMAILS: (payload) => contestEmailJobs.contestSettled(payload),
    CONTEST_EVENT_CHANGED_EMAILS: (payload) => contestEmailJobs.contestEventChanged(payload),
    CONTEST_REOPENED_EMAILS: (payload) => contestEmailJobs.contestReopened(payload),
    CONTEST_RESULTS_CORRECTED_EMAILS: (payload) => contestEmailJobs.contestResultsCorrected(payload),
    RESETTLE_SLOT_CONTESTS: (payload) => slotResettles.resettleSlotContests(payload),
    RESETTLE_CONTEST: (payload, context) => slotResettles.resettleContest(payload, context),
    CLOSE_RESETTLED_SLOT_FINDINGS: (payload) => slotResettles.closeResettledSlotFindings(payload),
    SETTLE_SLOT_CONTESTS: (payload) => eventLifecycleService.settleSlotContests(payload),
    SETTLE_CONTEST: settleContestJobHandler(contestSettlement),
    ACTIVATE_EVENT_CONTESTS: (payload) => eventLifecycleService.activateEventContests(payload),
    RELEASE_SPORT_EVENT: releaseSportEventJobHandler(appSportEvents),
    SETTLE_GAME_CONTESTS: (payload) => eventLifecycleService.settleFinishedGameContests(payload),
    SETTLE_GAME_CONTEST: (payload) => eventLifecycleService.settleGameContest(payload),
    REBUILD_LEADERBOARDS: rebuildLeaderboardsJobHandler({ snapshots: new PrismaContestLeaderboardSnapshotRepository(prisma), jobs: backgroundJobs.queue, rebuilder: contestService }),
    RESOLVE_MAPPED_PARTICIPANT_FINDINGS: resolveMappedParticipantFindingsJobHandler(integrationSyncFindings(prisma)),
    CLOSE_LEAGUE_CHAMPIONSHIP_YEAR: (payload) => championshipYears.closeJobYear(payload),
    CHECK_CHAMPIONSHIP_YEAR: (payload) => championshipYearCheck.checkJobYear(payload),
    YEAR_IN_REVIEW_EMAILS: (payload) => yearReviews.sendJobYear(payload),
    CROWN_DUE_CUPS: (payload) => cupCrowning.crownDueCups(payload),
    FLAG_CROWNED_CUP_CORRECTION: (payload) => cupCrowning.flagCrownedCupCorrection(payload),
    REFRESH_SEASON_COMPETITION_STATUS: (payload) => seasonCompetitionStatuses.refreshCompetitions(payload),
    REFRESH_SEASON_PHASE_STATUS: (payload) => seasonCompetitionStatuses.refreshPhase(payload.seasonPhaseId),
    SCORE_GAME_PLAYERS: async (payload) => {
      const counts = await gamePlayerScores.scoreGames(payload);
      return { changedCount: counts.rowsWritten, result: { ...counts } };
    },
  }, providerSyncRunLedger);
  backgroundJobRunner = runner;
  backgroundJobs.queue.wakes({ wake: () => { if (!backgroundJobsHeld) runner.wake(); } });

  // Route modules
  // Every suite signs in and signs up from one address; the limits' refusals have their own tests.
  const signInRateLimit = new SignInRateLimit({ now: () => new Date(), signInsPerAddressPerMinute: 1_000_000, signInsPerIdentifierPerMinute: 1_000_000, signUpsPerAddressPerMinute: 1_000_000 });
  testApp.register(authModule, { prefix: '/api/v1/auth', authService, passwordResetService, emailChangeUndoService, signInRateLimit });
  testApp.register(leaguesModule, {
    prefix: '/api/v1/leagues',
    planEntitlements,
    leagueService,
    invitationService,
    memberService,
    memberDirectoryService,
    leaguePlanService,
    leagueEventEmailSettingsService,
    leagueFeatureSwitchService,
    leagueSetupGuideService,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    users: adapters.users,
  });
  testApp.register(plansModule, {
    prefix: '/api/v1/plans',
    planEntitlements,
    readBillingConfig: () => settings.get(BILLING_SETTINGS),
  });
  testApp.register(billingModule, {
    prefix: '/api/v1/leagues/:id/billing',
    contestExpansionService,
    paymentHistoryService,
    leagueMemberships: adapters.leagueMemberships,
  });
  testApp.register(squadsModule, {
    prefix: '/api/v1/leagues/:id/squads',
    squadService,
    squadOwnerInvitationService,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    squadOwnerInvitations: adapters.squadOwnerInvitations,
  });
  testApp.register(invitationsModule, { prefix: '/api/v1/invitations', invitationService, users: adapters.users });
  testApp.register(teamInvitationsModule, { prefix: '/api/v1/team-invitations', squadOwnerInvitationService, authService, signInRateLimit });
  const contestManagementService = createContestManagementService(adapters, testApp.log, planEntitlements, { domainEvents, cups: cupService, tiers, contestOpened: contestNotices });
  testApp.register(contestsModule, { prefix: '/api/v1/leagues/:id/contests', planEntitlements, contestService, contestManagementService, leagues: adapters.leagues, leagueMemberships: adapters.leagueMemberships });
  testApp.register(contestManagementModule, {
    prefix: '/api/v1/leagues/:id/contest-management',
    contestManagementService,
    leaguePickerOrderReader: new LeaguePickerOrderReader({ favorites: adapters.leagueFavoriteSportLeagues, sports: adapters.sports }),
    leagueMemberships: adapters.leagueMemberships,
  });
  testApp.register(contestsByIdModule, { prefix: '/api/v1/contests', contestService, contests: adapters.contests, leagues: adapters.leagues, leagueMemberships: adapters.leagueMemberships });
  // The trophy room's routes, for the query-scaling tests of its reads (#1242).
  const closedYears = new PrismaLeagueChampionshipYearRepository(prisma);
  testApp.register(cupsModule, { prefix: '/api/v1/leagues/:id/cups', planEntitlements, closedYears, cupService, cups: adapters.cups, leagueMemberships: adapters.leagueMemberships });
  testApp.register(championshipModule, { prefix: '/api/v1/leagues/:id/championship', planEntitlements, closedYears, championshipService, championshipCalendarService, leagueMemberships: adapters.leagueMemberships });
  testApp.register(historyModule, { prefix: '/api/v1/leagues/:id/history', planEntitlements, closedYears, historyService, leagueMemberships: adapters.leagueMemberships });
  testApp.register(participantsModule, { prefix: '/api/v1/participants', participantService: integrationParticipantService(prisma, domainEvents, testApp.log), eventFieldCache: integrationEventFieldCache });
  testApp.register(usersModule, { prefix: '/api/v1/users', userService, authService, paymentHistoryService, emailPreferences: outbox.preferences });
  const eventsServices = integrationEventsModuleServices(prisma, { providerRegistry, webhookProviderIds, domainEvents, sportEventServices });
  const { sportLeaguePageService } = eventsServices;
  testApp.register(eventsModule, {
    prefix: '/api/v1/events', ingestionService, cdn, eventFieldCache: integrationEventFieldCache, ...eventsServices,
    slotTiebreakers: new SlotTiebreakerService({ now: () => new Date(), slots: new PrismaSlotTiebreakerRepository(prisma), findings: integrationSyncFindings(prisma), domainEvents }),
    slotStatuses,
    slotResettles,
  });
  testApp.register(sportsModule, { prefix: '/api/v1/sports', sports: adapters.sports });
  testApp.register(eventPagesModule, { prefix: '/api/v1/event-pages', eventPageService });
  testApp.register(contestConfigTemplatesModule, {
    prefix: '/api/v1/contest-config-templates',
    cdn,
    contestConfigTemplateService: new ContestConfigTemplateService(adapters.contestConfigTemplates, adapters.clutchCardOfferings, adapters.pollRanks, testApp.log),
  });
  testApp.register(sportLeaguesModule, {
    prefix: '/api/v1/sport-leagues',
    eventFieldCache: integrationEventFieldCache,
    cdn,
    sportLeagueService: sportEventServices.sportLeagues,
    sportLeagueOverviewService: new SportLeagueOverviewService({ now: () => new Date(), reader: adapters.sportLeagueOverviews }),
    sportLeaguePageService,
    seasonAdminService: new SeasonAdminService({ now: () => new Date(), seasons: adapters.sportLeagueSeasons, domainEvents, logger: testApp.log }),
  });
  const profiles = createProfileServices(adapters, testApp.log);
  testApp.register(platformTierProfilesModule, { prefix: '/api/v1/tier-profiles', platformTierProfiles: profiles.platformTierProfiles });
  testApp.register(platformPricingProfilesModule, { prefix: '/api/v1/pricing-profiles', platformPricingProfiles: profiles.platformPricingProfiles });
  testApp.register(platformScoringProfilesModule, { prefix: '/api/v1/scoring-profiles', platformScoringProfiles: profiles.platformScoringProfiles });
  testApp.register(platformRatingProfilesModule, { prefix: '/api/v1/rating-profiles', platformRatingProfiles: profiles.platformRatingProfiles });
  testApp.register(platformPointsProfilesModule, { prefix: '/api/v1/points-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  testApp.register(championshipYearsAdminModule, { prefix: '/api/v1/championship-years', championshipYearsAdmin: new ChampionshipYearAdminService({ now: () => new Date(), years: new PrismaChampionshipYearRepository(prisma) }) });
  testApp.register(platformChampionshipProfilesModule, { prefix: '/api/v1/championship-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  // The selection, prediction and squares services, each built once as index.ts builds them (#3004).
  const selectionWiring = { domainEvents, planEntitlements, email, appBaseUrl: readApplicationBaseUrl(process.env), logger: testApp.log };
  const selectionService = integrationSelectionService(prisma, selectionWiring);
  const predictionService = integrationPredictionService(prisma, selectionWiring);
  const squaresService = integrationSquaresService(prisma, selectionWiring);
  testApp.register(selectionsModule, { prefix: '/api/v1/selections', selectionService, predictionService, squaresService, contests: adapters.contests, leagues: adapters.leagues, leagueMemberships: adapters.leagueMemberships });
  testApp.register(pickPreviewModule, { prefix: '/api/v1/leagues/:id/pick-preview', selectionService, predictionService, leagueMemberships: adapters.leagueMemberships });
  testApp.register(platformModule, { prefix: '/api/v1/platform', ingestionConfigService, platformSettingsService, cdn });
  const activity = new ActivityService({ now: () => new Date(),
    jobs: new PrismaBackgroundJobRepository(prisma),
    retries: backgroundJobs.queue,
    syncRuns: providerSyncRuns,
    sportEvents: new PrismaSportEventRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
  });
  testApp.register(ingestionModule, {
    prefix: '/api/v1/ingestion',
    ingestionService,
    providerRegistry,
    leagueEventsSync,
    // A root admin's re-map onto another provider league (#2032), as index.ts wires it.
    providerRemap: new ProviderRemapService({
      now: () => new Date(),
      remap: new PrismaProviderRemapRepository(prisma),
      sportLeagues: new PrismaSportLeagueRepository(prisma),
      schedule: new ProviderSeasonScheduleReader(prisma, providerRegistry),
      findings: integrationSyncFindings(prisma, providerSettings),
      jobs: backgroundJobs.queue,
    }),
    activity,
    providerSettings: providerSettingsService,
  });
  sharedProviderSettings = providerSettings;
  testApp.register(syncFindingsModule, { prefix: '/api/v1/ingestion/sync-findings', syncFindings: integrationSyncFindings(prisma, providerSettings) });
  testApp.register(upcomingStartsModule, { prefix: '/api/v1/ingestion/upcoming-starts', upcomingStarts: new UpcomingStartsService({ reader: new PrismaUpcomingStartsReader(prisma), findings: integrationSyncFindings(prisma, providerSettings), now: () => new Date() }) });
  testApp.register(activityModule, { prefix: '/api/v1/activity', activity });
  testApp.register(customersModule, {
    prefix: '/api/v1/customers',
    customers: new CustomerService({ now: () => new Date(), reader: new PrismaCustomerReader(prisma) }),
  });
  testApp.register(emailEventsModule, {
    prefix: '/api/v1/email',
    deliveryEvents: outbox.deliveryEvents,
    verifier: new SnsMessageVerifier({ now: () => new Date(), fetchCertificate: integrationSns.fetchCertificate }),
    topicArn: TEST_TOPIC_ARN,
    confirmSubscription: (subscribeUrl) => {
      confirmedSnsSubscriptions.push(subscribeUrl);
      return Promise.resolve();
    },
  });
  testApp.register(emailUnsubscribeModule, { prefix: '/api/v1/email', preferences: outbox.preferences });
  testApp.register(systemEmailModule, { prefix: '/api/v1/platform/emails', systemEmails: outbox.systemEmails });
  // BALLDONTLIE webhooks (#1498), signed with the test secret; the syncs they queue are due a
  // minute out, so a drain leaves them waiting, as a burst's coalescing needs.
  testApp.register(providerWebhooksModule, {
    prefix: '/api/v1/provider-webhooks',
    now: () => new Date(),
    notifications: new ProviderNotificationService({
      now: () => new Date(),
      sportEvents: new PrismaSportEventRepository(prisma),
      games: new PrismaSportEventRoundMatchGameRepository(prisma),
      sportLeagues: new PrismaSportLeagueRepository(prisma),
      findings: integrationSyncFindings(prisma, providerSettings),
      jobs: backgroundJobs.queue,
    }),
    webhooks: providerWebhooks,
    providerSettings,
  });
  testApp.register(emailTestModule, { prefix: '/api/v1/platform/email', emailTest: outbox.test });

  await testApp.ready();
  return testApp;
}

/** Set up the Fastify app and Prisma client. Called once before all tests. */
export async function setupIntegrationTests(): Promise<void> {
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
  // Repositories the tests build themselves may write with no unit of work open, to seed and to
  // test one write; the app's routes refuse a write outside one, as the API does (#3005).
  const appBase = separateRelationLoads(appClient);
  appPrisma = unitOfWorkClient(appBase, 'allow');
  await Promise.all([prisma.$connect(), appBase.$connect()]);
  await cleanupTestData();
  await startIntegrationMailSink();
  app = await buildTestApp(unitOfWorkClient(appBase, 'refuse'));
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

/** Runs every due background job the app has queued, and resolves once none is left. */
export async function drainBackgroundJobs(): Promise<void> {
  await backgroundJobRunner?.drain();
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

async function startIntegrationMailSink(): Promise<void> {
  if (integrationSmtpServer) {
    return;
  }

  previousMailEnv = Object.fromEntries(
    MAIL_ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]),
  );

  const sink = await startSmtpSinkServer();
  integrationSmtpServer = sink;

  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(sink.port);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_FROM = 'noreply@integration.test';
  delete process.env.SMTP_USERNAME;
  delete process.env.SMTP_PASSWORD;
}

async function stopIntegrationMailSink(): Promise<void> {
  if (integrationSmtpServer) {
    const server = integrationSmtpServer;
    integrationSmtpServer = undefined;
    await server.close();
  }

  if (previousMailEnv) {
    for (const key of MAIL_ENVIRONMENT_KEYS) {
      const value = previousMailEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previousMailEnv = undefined;
  }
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
  const passwordHash = await bcrypt.hash(overrides.password ?? 'TestPass123', 10);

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
  await database.sportEventRoundMatch.deleteMany({
    where: {
      sportEvent: {
        sportEventParticipants: { some: { id: { in: sportEventParticipantIds } } },
      },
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
  await database.sportEventSlotParticipantValuation.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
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

  if (leagueIds.length > 0) {
    // The outbox keeps an email when what it is about goes, so the test leagues' emails go first.
    await prisma.emailMessage.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    await prisma.squadMembership.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
    // #218 — squad-owner invitations hold an FK to the squad, so they must go first. This was
    // missing because no integration test created one until the membership-invariant suite: the
    // squad-owner invitation ACCEPT route was not even registered in this harness.
    await prisma.squadOwnerInvitation.deleteMany({
      where: { leagueId: { in: leagueIds } },
    });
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
  // Matches name field rows, rounds and each other with RESTRICT foreign keys, so the bracket goes first.
  await prisma.sportEventRoundMatch.deleteMany();
  await prisma.sportEventParticipantStanding.deleteMany();
  await prisma.sportEventSlotParticipantValuation.deleteMany();
  await prisma.sportEventParticipant.deleteMany();
  await prisma.participantProviderMapping.deleteMany();
  // A bracket seat's Season team restricts that row's delete (#2182): the seats let go of it first.
  await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { seasonTeamId: { not: null } }, data: { seasonTeamId: null } });
  // A Season competition's champion restricts its participant's delete (#2158): the competitions let go first.
  await prisma.sportLeagueSeasonCompetition.updateMany({
    where: { championParticipantId: { not: null } },
    // poolmaster-allow-computed-write: teardown, not test data: the migrations' competitions outlive the test's participants, so their champion link is let go before those are deleted
    data: { championParticipantId: null },
  });
  // A week's poll row restricts its team's delete (#2165): the polls go first.
  await prisma.sportLeagueSeasonCompetitionSlotPollRank.deleteMany();
  await prisma.participant.deleteMany();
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
  await prisma.sportLeague.deleteMany({ where: { id: { in: testLeagueIds } } });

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
 * The sport league's Season Cup definition (#2036), made when it has none: every slot, tiered and
 * budget contests. A test sport league has no definitions until a test asks for one.
 */
export async function ensureSeasonCupDefinition(sportLeagueId: string, prisma: PrismaClient = getAppPrisma()): Promise<string> {
  const definition = await prisma.sportLeagueCupDefinition.upsert({
    where: { sportLeagueId_key: { sportLeagueId, key: 'SEASON' } },
    update: {},
    create: {
      sportLeagueId,
      key: 'SEASON',
      coverage: 'ALL_SLOTS',
      nameKind: 'SEASON',
      description: 'Every tiered and budget contest of the season.',
      contestTypes: { create: [{ contestType: 'TIERED' }, { contestType: 'BUDGET_PICK' }] },
    },
  });
  return definition.id;
}

/**
 * What settlement needs beyond its handler map (#2670): the queue its final box score reads go on,
 * and the sync findings, on the integration queue.
 */
export function integrationSettlementWiring(prisma: PrismaClient = getAppPrisma()): { jobs: BackgroundJobQueue; findings: ProviderSyncFindingService; championship: ChampionshipService; fieldCache: EventFieldCache } {
  return { jobs: integrationBackgroundJobs(prisma).queue, findings: integrationSyncFindings(prisma), championship: integrationChampionship(prisma), fieldCache: integrationEventFieldCache };
}

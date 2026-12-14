// PoolMaster API entry point for the active backend-first product surface.

import Fastify from 'fastify';
import { PrismaClient } from '@prisma/client';

// Core plugins
import { healthPlugin } from './plugins/health';
import { swaggerPlugin } from './plugins/swagger';
import { idPathParametersPlugin } from './plugins/id-path-parameters';
import { schemaComponentsPlugin } from './plugins/schema-components';
import { authGuard } from './plugins/auth-guard';
import { etagPlugin } from './plugins/etag-support';
import { requestLoggingContext } from './plugins/request-logging-context';
import { requestReadMemo } from './plugins/request-read-memo';
import { unitOfWorkRoutes } from './plugins/unit-of-work';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK, logUnitOfWorkFailuresTo, unitOfWorkClient } from './core/unit-of-work';
import { requestJobStart } from './plugins/request-job-start';
import { requestQueryUsage } from './plugins/request-query-usage';
import { FASTIFY_AJV_OPTIONS } from './plugins/string-transforms';
import { FASTIFY_SCHEMA_CONTROLLER } from './plugins/serializer-cache';
import { globalErrorHandler } from './core/error-handler';
import { createFastifyLoggerOptions } from './core/logger';
import { readAppEnv, readListenPort, readTrustProxy } from './core/config';
import { currentJobStart } from './core/job-start';
import { readTaskRole, taskRolePlan } from './core/task-role';
import { PostgresJobLock } from './core/job-lock';
import { lockedSweeps } from './core/locked-sweep';
import { NightlyCleanupScheduler } from './core/nightly-cleanup';
import { createCdnInvalidator } from './core/cdn-invalidator';
import { systemClock } from './core/clock';
import { LeagueMembershipCache, readLeagueMembershipCacheTtlMs } from './core/league-membership-cache';
import { countingQueries } from './core/request-query-usage';
import { separateRelationLoads } from './core/relation-load-strategy';

// Domain modules (core-api)
import { authModule } from './modules/auth/routes';
import { SignInRateLimit } from './modules/auth/sign-in-rate-limit';
import { RefreshTokenRetention } from './modules/auth/refresh-token-retention';
import { AbandonedDraftRetention } from './modules/contests/abandoned-draft-retention';
import { leaguesModule } from './modules/leagues/routes';
import { squadsModule } from './modules/squads/routes';
import { invitationsModule } from './modules/invitations/routes';
import { teamInvitationsModule } from './modules/team-invitations/routes';
import { contestsModule, contestsByIdModule } from './modules/contests/routes';
import { cupsModule } from './modules/cups/routes';
import { championshipModule } from './modules/championship/routes';
import { championshipYearsAdminModule } from './modules/championship/year-admin-routes';
import { ChampionshipYearAdminService } from './modules/championship/year-admin-service';
import { historyModule } from './modules/history/routes';
import { AuthService } from './modules/auth/auth-service';
import { PasswordResetService } from './modules/auth/password-reset-service';
import { EmailChangeUndoService } from './modules/auth/email-change-undo-service';
import { PasswordChangedNotifier } from './modules/auth/password-changed-notifier';
import { UserService } from './modules/users/user-service';
import { PaymentHistoryService } from './modules/billing/payment-history-service';
import { ContestExpansionService } from './modules/billing/contest-expansion-service';
import { LeagueService } from './modules/leagues/service';
import { InvitationService } from './modules/leagues/invitation-service';
import { MemberService } from './modules/leagues/member-service';
import { MemberDirectoryService } from './modules/leagues/member-directory-service';
import { LeagueEventEmailSettingsService } from './modules/leagues/event-email-settings-service';
import { LeagueFeatureSwitchService } from './modules/leagues/feature-switch-service';
import { LeagueSetupGuideService } from './modules/leagues/setup-guide-service';
import { LeaguePlanService } from './modules/plans/league-plan-service';
import { SquadService } from './modules/squads/service';
import { SquadOwnerInvitationService } from './modules/squads/owner-invitation-service';
import { HistoryService } from './modules/history/service';
import { YearReviewService } from './modules/history/year-review-service';
import { contestManagementModule } from './modules/contest-management/routes';
import { contestConfigTemplatesModule } from './modules/contest-config-templates/routes';
import { eventsModule } from './modules/events/routes';
import { SeasonSlotDatesService } from './modules/events/season-slot-dates-service';
import { LockTimeService } from './modules/events/lock-time-service';
import { SlotTiebreakerService } from './modules/events/slot-tiebreaker-service';
import { SlotStatusService } from './modules/events/slot-status-service';
import { SeasonCompetitionStatusService } from './modules/events/season-competition-status-service';
import { SlotResettleService } from './modules/events/slot-resettle-service';
import { ChampionshipYearCloseService } from './modules/championship/year-close-service';
import { ChampionshipYearSettleScheduler } from './modules/championship/year-settle-service';
import { ChampionshipYearCheck } from './modules/championship/year-check-service';
import { CupCrowningService } from './modules/cups/cup-crowning-service';
import { ProviderRemapService } from './modules/ingestion/remap/provider-remap-service';
import { CupService } from './modules/cups/service';
import { createEventPageService } from './modules/event-pages/wiring';
import { ChampionshipService } from './modules/championship/service';
import { ChampionshipCalendarService } from './modules/championship/calendar-service';
import { sportsModule } from './modules/sports/routes';
import { sportLeaguesModule } from './modules/sport-leagues/routes';
import { platformChampionshipProfilesModule, platformPointsProfilesModule, platformPricingProfilesModule, platformRatingProfilesModule, platformScoringProfilesModule, platformTierProfilesModule } from './modules/profiles/routes';
import { createProfileServices } from './modules/profiles/wiring';
import { eventPagesModule } from './modules/event-pages/routes';
import { participantsModule } from './modules/participants/routes';
import { usersModule } from './modules/users/routes';
import { platformModule } from './modules/platform/routes';
import { IngestionConfigService } from './modules/platform/ingestion-config-service';
import { AppSettingsService } from './modules/platform/app-settings-service';
import { SETTINGS_GROUPS } from './modules/platform/settings-groups';
import { PlatformSettingsService } from './modules/platform/platform-settings-service';
import { ingestionModule } from './modules/ingestion/routes';
import { providerWebhooksModule, readBalldontlieWebhookSecret } from './modules/ingestion/provider-webhook-routes';
import { ProviderNotificationService } from './modules/ingestion/provider-notifications';
import { GamePlayerScoreService } from './modules/player-scores/game-player-score-service';
import { RatingBoxScoreBackfill } from './modules/player-ratings/rating-box-score-backfill';
import { PlayerRatingService } from './modules/player-ratings/player-rating-service';
import { ProviderCode, ProviderSyncKind } from '@poolmaster/shared/domain';
import { notifiedProviderCadenceOf, providerLeagueQuietAfterMs, providerLeagueSendsNotifications, providerLeagueStatCorrectionHours, providerLeagueTypicalGameMinutes } from './modules/ingestion/notified-provider-cadence';
import { ProviderSettingsStore } from './modules/ingestion/provider-settings-store';
import { ProviderWebhookSwitch } from './modules/ingestion/provider-webhook-switch';
import { providerLookupOf } from './modules/ingestion/provider-lookup';
import { ProviderSettingsService } from './modules/ingestion/provider-settings-service';
import { setProviderCatalog } from './adapters/provider-catalog';
import { IngestionService } from './modules/ingestion/ingestion-service';
import { plansModule } from './modules/plans/routes';
import { PlanEntitlementsService } from './modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from './modules/plans/plan-settings';
import { BILLING_SETTINGS } from './modules/billing/billing-settings';
import { billingModule } from './modules/billing/routes';
import { PrismaUnitOfWork } from './adapters';
import { buildAdapters } from './composition/adapters';
import { clientLogsModule } from './modules/client-logs/routes';
import { ClientLogService } from './modules/client-logs/service';
import { versionModule } from './modules/version/routes';
import { VersionService } from './modules/version/service';
import { readVersionInfo } from './core/version-info';

// Draft module
import { selectionsModule } from './modules/selections/routes';
import { pickPreviewModule } from './modules/selections/preview-routes';
import { SelectionService } from './modules/selections/service';
import { DrawReceipts } from './modules/selections/draw-receipts';
import { PredictionService } from './modules/selections/prediction-service';
import { SquaresService } from './modules/selections/squares-service';
import { ContestEntryPickService } from './modules/contest-entry-picks';
import { SportEventTierService } from './modules/events/sport-event-tier-service';
import { writePlayerFieldRows } from './modules/ingestion/persistence/player-field-rows';

// Ingestion module
import { ProviderRegistry, EventFeedSync, publishLiveScoreUpdate } from './modules/ingestion/core';
import type { IngestionCallbacks, SportEventDetail } from './modules/ingestion/core';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import { IngestionPersistence } from './modules/ingestion/persistence/ingestion-persistence';
import { createEventLifecycleService, createPlayerTierSetService, createSportEventServices } from './modules/events/wiring';
import { createEventFieldCache } from './modules/events/event-field-cache';
import { DomainEvents } from './modules/domain-events';
import { EventLifecycleScheduler } from './modules/events/event-lifecycle-scheduler';
import { SquaresAutoDrawScheduler } from './modules/selections/squares-auto-draw-scheduler';
import { drawSquaresBoardJobHandler } from './modules/selections/squares-draw-job-handler';
import { SweepstakesAutoDrawScheduler } from './modules/selections/sweepstakes-auto-draw-scheduler';
import { drawSweepstakesJobHandler } from './modules/selections/sweepstakes-draw-job-handler';
import { sweepstakesDrawReceiptsJobHandler } from './modules/selections/draw-receipts-job-handler';
import { SportEventAutoReleaseScheduler } from './modules/events/sport-event-auto-release-scheduler';
import { releaseSportEventJobHandler } from './modules/events/release-sport-event-job';
import { reopenVoidedEntryWeeksJobHandler, voidUnplayedGamePicksJobHandler } from './modules/selections/void-game-picks-job';
import { ProviderSeasonScheduleReader } from './modules/events/provider-season-schedule-reader';
import { SyncTick } from './modules/ingestion/sync-tick';
import { ProviderFindingsCheck } from './modules/ingestion/findings/provider-findings-check';
import { EventSyncJobs } from './modules/ingestion/event-sync-jobs';
import { submittedSyncRunIdsOf } from './modules/ingestion/event-sync-job-requests';
import { SeasonFirstGameRead } from './modules/events/season-first-game-read';
import { LeagueEventsSync } from './modules/events/league-events-sync';
import { LeagueRosterSync } from './modules/ingestion/roster/league-roster-sync';
import { EventBoxScoreSync } from './modules/ingestion/stats/event-box-score-sync';
import { GameBoxScoreSync } from './modules/ingestion/stats/game-box-score-sync';
import { activityModule } from './modules/activity/routes';
import { requestLimitPlugin } from './plugins/request-limit';
import { ActivityService } from './modules/activity/activity-service';
import { customersModule } from './modules/customers/routes';
import { CustomerService } from './modules/customers/customer-service';
import { SyncedFieldValuationService } from './modules/events/synced-field-valuation';
import { SyncedFieldFollowUps } from './modules/events/synced-field-follow-ups';
import {
  createContestEmailJobs,
  createContestExpandedNotices,
  createContestNotices,
  createEntryReceipts,
  createDraftEventNotices,
  createSlotResettleNotices,
  createDueNotifications,
  createEntryReminders,
  createCommissionerNotices,
  createLiveStandings,
  createMemberJoinedNotices,
  createPlanPreviewNotices,
  DueNotificationKind,
  staggeredDueNotificationsSchedulers,
} from './modules/notifications';
import { ProviderSyncRunLedger } from './modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncRunDetailsRetention, SyncRunRetention } from './modules/ingestion/persistence/sync-run-retention';
import { ProviderSyncFindingService } from './modules/ingestion/findings/provider-sync-finding-service';
import { SyncFindingRetention } from './modules/ingestion/findings/sync-finding-retention';
import { CurrentSeasonRecompute } from './modules/sport-catalog/current-season-recompute';
import { syncFindingsModule } from './modules/ingestion/findings/routes';
import { upcomingStartsModule } from './modules/ingestion/upcoming-starts-routes';
import { UpcomingStartsService } from './modules/ingestion/upcoming-starts-service';
import { resolveMappedParticipantFindingsJobHandler } from './modules/ingestion/findings/mapped-participant-findings-job';
import { ProviderRateLimitWatch } from './modules/ingestion/findings/provider-rate-limit-watch';
import { ParticipantService } from './modules/participants/service';
import { registerConfiguredProviders, type SportDataProviderFactory } from './modules/ingestion/core/provider-wiring';
import { createContestService, createContestSettlementService } from './modules/contests/wiring';
import { createContestManagementService, createContestOfferingsReader, createContestOpeningReader } from './modules/contest-management/wiring';
import { LeaguePickerOrderReader } from './modules/contest-management/picker-order';
import { ContestConfigTemplateService } from './modules/contest-config-templates/service';
import { SportLeaguePageService } from './modules/sport-catalog/sport-league-page';
import { SportLeagueOverviewService } from './modules/sport-catalog/sport-league-overview';
import { SeasonAdminService } from './modules/sport-catalog/season-admin-service';
import { SeasonSlotGamesService } from './modules/events/season-slot-games-service';
import { SeasonSlotWindowService } from './modules/events/season-slot-window-service';
import { rebuildLeaderboardsJobHandler } from './modules/contests/leaderboard-rebuild-job-requests';
import { settleContestJobHandler } from './modules/contests/settle-slot-job-requests';
import { buildPlayerTierSetsJobHandler } from './modules/events/player-tier-sets-job';
import { planPreviewEndingJobHandler } from './modules/notifications/plan-preview-ending-job-handler';
import { memberJoinedNextDayJobHandler } from './modules/notifications/member-joined-job-handler';
import { commissionerNoticesJobHandler } from './modules/notifications/commissioner-notices-job-handler';
import { recheckAllRemindersJobHandler, recheckEventRemindersJobHandler } from './modules/notifications/recheck-reminders-job';
import { contestEntryRemindersJobHandler } from './modules/notifications/entry-reminders-job-handler';
import { contestLiveStandingsJobHandler, sportEventLiveStandingsJobHandler } from './modules/notifications/live-standings-job-handler';
import { sportEventStillDraftEmailsJobHandler } from './modules/notifications/draft-event-notices-job-handler';
import { scoringFamilyForEvent } from './modules/scoring-families';
import {
  EMAIL_SETTINGS,
  createEmailOutbox,
  SnsMessageVerifier,
  readApplicationBaseUrl,
  readSesEventsTopicArn,
} from './modules/email';
import { emailEventsModule } from './modules/email/email-events-routes';
import { emailUnsubscribeModule } from './modules/email/email-unsubscribe-routes';
import { emailTestModule } from './modules/email/email-test-routes';
import { systemEmailModule } from './modules/email/system-email-routes';
import {
  BackgroundJobQueue,
  BackgroundJobRetention,
  BackgroundJobRunner,
  readBackgroundJobPollMs,
} from './modules/background-jobs';

/**
 * Milliseconds since the process started at each step of booting, logged once the server
 * listens (#2555), so a slow start on a small task shows which step took the time.
 */
const bootPhasesMs: { modulesLoaded: number; routesCompiled?: number; settingsLoaded?: number; appBuilt?: number; listening?: number } = { modulesLoaded: Math.round(performance.now()) };

export interface BuildAppOptions {
  /** Builds the sport data providers from the Provider rows; a test passes its own fake (#2039). */
  readonly buildSportDataProviders?: SportDataProviderFactory;
}

export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: createFastifyLoggerOptions('core-api'),
    trustProxy: readTrustProxy(),
    ajv: FASTIFY_AJV_OPTIONS,
    schemaController: FASTIFY_SCHEMA_CONTROLLER,
  });
  // Counts each request's queries against its budget (#1244), and loads each relation with its own
  // statement unless a read asks for one joined statement (#2544).
  // Each write route and job runs in one unit of work, and a write outside one throws (#3005).
  const prisma = unitOfWorkClient(countingQueries(separateRelationLoads(new PrismaClient())), 'refuse');
  // The event fields this task read lately (#1163): one cache for every field reader and writer, and the routes that forget them.
  const eventFieldCache = createEventFieldCache(process.env);
  // This task's league membership reads, kept for a short TTL (#1355): every membership adapter reads through it.
  const leagueMembershipCache = new LeagueMembershipCache(readLeagueMembershipCacheTtlMs(process.env), systemClock);
  // Every repository, reader and transaction adapter, built once and handed out as its port (#3004).
  const adapters = buildAdapters(prisma, { leagueMembershipCache });
  // Every sweep and job runs its writes in one unit of work (#3005).
  const jobUnitOfWork = new PrismaUnitOfWork(prisma, JOB_UNIT_OF_WORK);
  const isOpenApiExport = process.env.OPENAPI_EXPORT === 'true';
  // Whether this task serves requests, runs the background work, or both (#1186).
  const role = taskRolePlan(readTaskRole(process.env));


  // The providers come from their rows (#1997): read, and their adapters registered, when the app is ready.
  const registry = new ProviderRegistry();
  const providerSettings = new ProviderSettingsStore(adapters.providerSettings, app.log);
  // Sport league and event reads name their sync provider from these rows (#2063).
  setProviderCatalog(providerSettings);
  const balldontlieWebhookSecret = readBalldontlieWebhookSecret(process.env);
  const providerWebhooks = new ProviderWebhookSwitch(providerSettings, {
    ...(balldontlieWebhookSecret !== undefined && { [ProviderCode.BALLDONTLIE]: balldontlieWebhookSecret }),
  });
  const providers = providerLookupOf(providerSettings, registry);
  // One reader of each provider's season schedule, rosters and box scores (B4c moves its Prisma reads to an adapter).
  const seasonSchedule = new ProviderSeasonScheduleReader(prisma, registry);
  const webhookProviderIds = () => providerWebhooks.onProviderIds();
  const appSettings = new AppSettingsService({
    repository: adapters.platformRuntimeConfig,
    groups: SETTINGS_GROUPS,
    env: process.env,
    logger: app.log,
  });
  // The one reader of PLAN_CONFIG: what each league's plan allows (#944).
  const planEntitlements = new PlanEntitlementsService({
    leagues: adapters.leagues,
    readConfig: () => appSettings.get(PLAN_SETTINGS),
  });
  // One email outbox for the whole app; EMAIL_CONFIG and the league's plan decide on every email whether it is queued.
  const { email, sender: emailSender, deliveryEvents, preferences: emailPreferences, test: emailTest, retention: emailRetention, systemEmails } = createEmailOutbox({
    ports: adapters,
    unitOfWork: new PrismaUnitOfWork(prisma, ROUTE_UNIT_OF_WORK),
    readConfig: () => appSettings.get(EMAIL_SETTINGS),
    planEntitlements,
    env: process.env,
    logger: app.log,
    wakesSender: role.runsBackgroundWork,
    senderTickMs: role.emailSenderTickMs,
  });
  const appBaseUrl = readApplicationBaseUrl(process.env);
  // Work a request hands off rather than waits for (#1439): queued here, run by the runner below.
  // Each job records what started it: the request, sweep or job's handler under way (#1861).
  // A sync job is keyed to its Provider row from the settings the task holds (#2040).
  const backgroundJobs = new BackgroundJobQueue({ now: systemClock, jobs: adapters.backgroundJobs, currentStart: currentJobStart, providerIdOf: (code) => providerSettings.byCode(code)?.id });
  // The app's one tier service (#3004): contests, selections, notices and the event admin read tiers through it.
  const tiers = new SportEventTierService({
    now: systemClock,
    sportEvents: adapters.sportEvents,
    tiers: adapters.sportEventSlotTiers,
    valuations: adapters.sportEventSlotParticipantValuations,
    field: adapters.sportEventParticipants,
    matches: adapters.sportEventRoundMatches,
    participants: adapters.participants,
    ratings: adapters.playerRatings,
    platformTierProfiles: adapters.platformTierProfiles,
    platformPricingProfiles: adapters.platformPricingProfiles,
    logger: app.log,
  });
  const contestNotices = createContestNotices(adapters, { email, jobs: backgroundJobs, appBaseUrl, logger: app.log, tiers });
  // A contest going live or completing queues its league's email as a job (#1387).
  const contestEmailJobs = createContestEmailJobs(adapters, { notices: contestNotices, logger: app.log });
  // The one contest service (#3004): the contest routes, entry receipts, cups and the leaderboard rebuild job.
  const contestService = createContestService(adapters, app.log, { planEntitlements, tiers, email, appBaseUrl, fieldCache: eventFieldCache });
  // What follows each change (#1946): built once, with every dependency its handlers need.
  const domainEvents = new DomainEvents({
    queue: backgroundJobs,
    sportEventChanged: contestNotices,
  });
  // The one participant service (#3004): the participants routes and the sync findings' resolution.
  const participantService = new ParticipantService(adapters.participants, adapters.participantProviderMappings, domainEvents, systemClock, app.log.child({ module: 'participants.service' }));
  // The one list of problems the sync found (#1999); the sync raises them, Findings lists them.
  const syncFindings = new ProviderSyncFindingService({
    now: systemClock,
    repository: adapters.providerSyncFindings,
    providers: providerSettings,
    participants: participantService,
    slotNamePatterns: adapters.slotNamePatterns,
    jobs: backgroundJobs,
    domainEvents,
    logger: app.log,
  });
  // Each event slot's tiebreaker game (#2048): the rule's job and the Slots tab both write through it.
  // Voids the picks on games postponed or moved away (#2016): the void job's handler.
  const entryReceipts = createEntryReceipts(adapters, { email, appBaseUrl, logger: app.log });
  // The one prediction service (#716): the pick routes, the preview and the void job's handler.
  const predictionService = new PredictionService({
    now: systemClock,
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
    receipts: entryReceipts,
    domainEvents,
    logger: app.log,
  });
  const gamePickVoids = predictionService;
  const seasonSlotDates = new SeasonSlotDatesService({
    seasons: adapters.sportLeagueSeasons,
    domainEvents,
    logger: app.log,
  });
  // Lock times (#3077): when entries and picks on each slot and Game close.
  const lockTimes = new LockTimeService({ seasons: adapters.sportLeagueSeasons, domainEvents, logger: app.log, now: systemClock });
  const slotTiebreakers = new SlotTiebreakerService({
    now: systemClock,
    slots: adapters.slotTiebreakers,
    findings: syncFindings,
    domainEvents,
    logger: app.log,
  });
  // A Provider that keeps rate limiting raises a finding on each league it syncs (#2038).
  const providerRateLimits = new ProviderRateLimitWatch({
    now: systemClock,
    findings: syncFindings,
    providers: providerSettings,
    syncedLeagues: () => adapters.sportLeagues.findEventSynced(),
    logger: app.log,
  });
  // A league's championship standings (#863): settlement, the championship routes and the year close read them here.
  const championshipService = new ChampionshipService({
    finishes: adapters.championships,
    leagues: adapters.leagues,
    squads: adapters.squads,
    closedYears: adapters.leagueChampionshipYears,
    pointsProfiles: adapters.pointsProfiles,
    championshipProfiles: adapters.championshipProfiles,
    logger: app.log,
  });
  const championshipCalendarService = new ChampionshipCalendarService({ now: systemClock, years: adapters.leagueChampionshipYears, settleSeasons: adapters.championshipYears, cups: adapters.cups, planEntitlements, logger: app.log });
  const contestSettlement = createContestSettlementService(adapters, app.log, { domainEvents, jobs: backgroundJobs, findings: syncFindings, championship: championshipService, fieldCache: eventFieldCache });
  const eventLifecycleService = createEventLifecycleService(adapters, {
    now: systemClock,
    domainEvents,
    logger: app.log,
    contestSettlement,
    jobs: backgroundJobs,
    findings: syncFindings,
    goLiveJobs: backgroundJobs,
  });
  // Status bubbles up from Matches to slots to the event (#2013), on the refresh jobs' handlers.
  const slotStatuses = new SlotStatusService({
    now: systemClock,
    slots: adapters.slotStatuses,
    sportEvents: adapters.sportEvents,
    eventLifecycle: eventLifecycleService,
    domainEvents,
    findings: syncFindings,
    locks: lockTimes,
    logger: app.log,
  });
  // Season competition and phase status, and the champion (#2158): the slots' status bubbles on up.
  const seasonCompetitionStatuses = new SeasonCompetitionStatusService({
    statuses: adapters.seasonCompetitionStatuses,
    domainEvents,
    findings: syncFindings,
    logger: app.log,
  });
  // A root admin's Re-settle of a slot (18.B): its route and its two jobs, through the one settlement.
  const slotResettles = new SlotResettleService({
    now: systemClock,
    slots: adapters.slotStatuses,
    resettles: adapters.contestResettles,
    settlement: contestSettlement,
    findings: syncFindings,
    domainEvents,
    jobs: backgroundJobs,
    sportEvents: adapters.sportEvents,
    notices: createSlotResettleNotices(adapters, { email, appBaseUrl, logger: app.log }),
    logger: app.log,
  });
  // A league's championship year closes once nothing in it is unfinished (#2021), on the close jobs' handlers.
  const championshipYears = new ChampionshipYearCloseService({ now: systemClock, years: adapters.leagueChampionshipYears, standings: championshipService, domainEvents, logger: app.log });
  // The one cup service (#841): the cups routes, contest creation, a league's history and the crowning job all read cups through it.
  const cupService = new CupService({
    now: systemClock,
    cups: adapters.cups,
    leagues: adapters.leagues,
    pointsProfiles: adapters.pointsProfiles,
    liveContests: contestService,
    squads: adapters.squads,
    sportLeagues: adapters.sportLeagues,
    logger: app.log,
  });
  // A league's past (#837), for its routes and the year's review.
  const historyService = new HistoryService({
    finishes: adapters.championships,
    squads: adapters.squads,
    leagues: adapters.leagues,
    championship: championshipService,
    cups: cupService,
    closedYears: adapters.leagueChampionshipYears,
    contests: adapters.contests,
    now: systemClock,
    logger: app.log,
  });
  // A closed year's review goes out by itself (#2666), on its own job.
  const yearReviews = new YearReviewService({
    history: historyService,
    leagues: adapters.leagues,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    users: adapters.users,
    appBaseUrl,
    email,
    planEntitlements,
    logger: app.log,
  });
  // The public event pages (#1007), for their routes and the commissioner notices that link to them.
  const eventPageService = createEventPageService({
    now: systemClock,
    pages: adapters.eventPages,
    openingReader: () => createContestOpeningReader(adapters),
    clutchCardOffering: adapters.clutchCardOfferings,
    polls: adapters.pollRanks,
    scoringProfiles: adapters.platformScoringProfiles,
    logger: app.log,
  });
  // Cups crown on their own (#2036), and a correction to a crowned cup's contest is a finding.
  const cupCrowning = new CupCrowningService({
    now: systemClock,
    cups: adapters.cups,
    standings: cupService,
    findings: syncFindings,
    jobs: backgroundJobs,
    logger: app.log,
  });
  // One set of event services for the admin routes, the synced event creation sweep and the draft event notices.
  const sportEventServices = createSportEventServices(adapters, app.log.child({ module: 'events.service' }), tiers, eventLifecycleService, domainEvents, syncFindings, () => appSettings.get(EMAIL_SETTINGS), providers, seasonSchedule, (input) => writePlayerFieldRows(prisma, input, domainEvents), eventFieldCache);
  const memberJoined = createMemberJoinedNotices(adapters, { email, jobs: backgroundJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log });
  // Admin saves, and provider syncs that load an event's field, clear the public reads CloudFront keeps (#1181).
  const cdn = createCdnInvalidator(process.env, app.log, systemClock);
  const ingestionPersistence = new IngestionPersistence(prisma, domainEvents, systemClock, app.log, eventFieldCache, cdn, syncFindings);
  const jobLock = new PostgresJobLock(process.env.DATABASE_URL, app.log);
  const eventLifecycleScheduler = new EventLifecycleScheduler({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    sportEvents: adapters.sportEvents,
    jobs: backgroundJobs,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  // A squares board nobody has drawn draws its numbers five minutes before kickoff (#1760), in a job of its own (#1773).
  // The one squares service (#1760): the board routes and the automatic draw.
  const squaresService = new SquaresService({
    now: systemClock,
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
    receipts: entryReceipts,
    logger: app.log,
  });
  const squaresAutoDraws = squaresService;
  const squaresAutoDrawScheduler = new SquaresAutoDrawScheduler({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    squares: adapters.squares,
    jobs: backgroundJobs,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  // A Sweepstakes nobody has drawn is dealt five minutes before its cutoff (#2700), in a job of its own.
  // The one selection service (#324): the selection room, the preview, the automatic draw and its receipts.
  const selectionService = new SelectionService({
    now: systemClock,
    contests: adapters.contests,
    configurations: adapters.contestConfigurations,
    entries: adapters.contestEntries,
    memberships: adapters.leagueMemberships,
    squadMemberships: adapters.squadMemberships,
    field: adapters.sportEventParticipants,
    participants: adapters.participants,
    picks: adapters.contestEntryPicks,
    // The one pick-write path (plans/117 §7.1); B4b moves its Prisma reads behind a port.
    pickWrites: new ContestEntryPickService(adapters.contestEntryPickWriter, app.log),
    tiers,
    sportEvents: adapters.sportEvents,
    matches: adapters.sportEventRoundMatches,
    entryReceipts: contestService,
    domainEvents,
    logger: app.log,
  });
  const sweepstakesAutoDraws = selectionService;
  const sweepstakesAutoDrawScheduler = new SweepstakesAutoDrawScheduler({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    contests: adapters.contests,
    jobs: backgroundJobs,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  // The emails that come due on the clock (#845), each kind on a timer and lock of its own so a
  // slow one never holds up another or the lifecycle sweep, their ticks spread over the interval.
  // Each contest's entry reminder check runs as its own job, which the sweep queues (#2848).
  const entryReminders = createEntryReminders(adapters, { email, jobs: backgroundJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, tiers });
  // Each draw's receipts are a job the receipts sweep queues (#2853).
  const drawReceipts = new DrawReceipts({ contests: adapters.contests, selections: selectionService, jobs: backgroundJobs, logger: app.log });
  // Each league's Premium preview ending reminder is a job the preview notices sweep queues (#2852).
  const planPreviewNotices = createPlanPreviewNotices(adapters, { email, jobs: backgroundJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, planEntitlements });
  // Each league's commissioner notices are a job the commissioner notices sweep queues (#2850).
  const commissionerNotices = createCommissionerNotices(adapters, { email, jobs: backgroundJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, eventPages: eventPageService, offerings: createContestOfferingsReader(adapters) });
  // Live standings have no sweep: a results write queues its event's job, which queues each live contest's (#2849).
  const liveStandings = createLiveStandings(adapters, { email, jobs: backgroundJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, planEntitlements, leaderboards: contestService, fieldCache: eventFieldCache });
  // Each draft event's warning runs as its own job, which the sweep queues (#2917).
  const draftEventNotices = createDraftEventNotices(adapters, { email, jobs: backgroundJobs, appBaseUrl, logger: app.log, releaseReadiness: sportEventServices.sportEvents });
  const dueNotificationsSchedulers = staggeredDueNotificationsSchedulers([
    ...createDueNotifications({
      memberJoined,
      entryReminders,
      planPreviewNotices,
      commissionerNotices,
      draftEventNotices,
    }),
    // A sweepstakes draw's receipts, queued by the draw for the sweep (#1171).
    { kind: DueNotificationKind.DRAW_RECEIPTS, notifications: drawReceipts },
  ], { jobLock, sweeps: lockedSweeps, logger: app.log, unitOfWork: jobUnitOfWork, now: systemClock });
  // #1175: tables that grow without end are trimmed to their retention periods once a night.
  const nightlyCleanupScheduler = new NightlyCleanupScheduler({
    steps: [
      new RefreshTokenRetention(adapters.refreshTokens),
      emailRetention,
      new SyncRunDetailsRetention(adapters.providerSyncRuns),
      new SyncRunRetention(adapters.providerSyncRuns),
      new SyncFindingRetention(adapters.providerSyncFindings),
      new AbandonedDraftRetention(adapters.contests, app.log),
      new BackgroundJobRetention(adapters.backgroundJobs),
      new CurrentSeasonRecompute(adapters.sportLeagueSeasons, app.log),
    ],
    jobLock,
    logger: app.log,
    now: systemClock,
  });
  const ingestionConfigService = new IngestionConfigService(appSettings, app.log);
  const platformSettingsService = new PlatformSettingsService({
    settings: appSettings,
    runtimeConfigs: adapters.platformRuntimeConfig,
    users: adapters.users,
    domainEvents,
    logger: app.log,
  });

  // The account, league, team and invitation services their routes receive (#3004), each built once.
  // The league and team services still take the client for their own Prisma calls, which #3004's
  // B4 moves behind ports.
  const authService = new AuthService(adapters.users, adapters.refreshTokens, adapters.userCredentials, systemClock, app.log);
  const passwordResetService = new PasswordResetService({
    now: systemClock,
    users: adapters.users,
    userCredentials: adapters.userCredentials,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
    email,
    appBaseUrl,
    logger: app.log,
  });
  const emailChangeUndoService = new EmailChangeUndoService({
    now: systemClock,
    users: adapters.users,
    userCredentials: adapters.userCredentials,
    emailChangeUndoTokens: adapters.emailChangeUndoTokens,
    passwordResetTokens: adapters.passwordResetTokens,
    refreshTokens: adapters.refreshTokens,
    emailChanges: adapters.emailChangeTransaction,
    email,
    appBaseUrl,
    logger: app.log,
  });
  const userService = new UserService(
    adapters.users,
    adapters.userCredentials,
    adapters.refreshTokens,
    adapters.passwordResetTokens,
    new PasswordChangedNotifier(adapters.users, email, appBaseUrl, app.log),
    emailChangeUndoService,
    passwordResetService,
    systemClock, app.log,
  );
  const paymentHistoryService = new PaymentHistoryService({ payments: adapters.leaguePayments, logger: app.log });
  const leagueService = new LeagueService({ now: systemClock, membershipCache: leagueMembershipCache,
    leagues: adapters.leagues,
    memberships: adapters.leagueMemberships,
    joins: adapters.leagueJoinTransaction,
    users: adapters.users,
    pointsProfiles: adapters.pointsProfiles,
    championshipProfiles: adapters.championshipProfiles,
    cupSettings: adapters.leagueCupSettingsTransaction,
    contests: adapters.contests,
    logger: app.log,
  });
  const invitationService = new InvitationService({ now: systemClock,
    invitations: adapters.leagueInvitations,
    memberships: adapters.leagueMemberships,
    leagues: adapters.leagues,
    joins: adapters.leagueJoinTransaction,
    users: adapters.users,
    contests: adapters.contests,
    memberJoined,
    squadMemberships: adapters.squadMemberships,
    logger: app.log,
    email,
    invitationEmails: adapters.invitationEmailTransaction,
    appBaseUrl,
  });
  const memberService = new MemberService({
    leagueMemberships: adapters.leagueMemberships,
    membershipTransaction: adapters.membershipTransaction,
    logger: app.log,
  });
  const memberDirectoryService = new MemberDirectoryService(adapters.leagueMemberships, adapters.users);
  const leaguePlanService = new LeaguePlanService({ now: systemClock, leagues: adapters.leagues, planEntitlements, logger: app.log });
  const leagueEventEmailSettingsService = new LeagueEventEmailSettingsService({
    leagues: adapters.leagues,
    favorites: adapters.leagueFavoriteSportLeagues,
    sportLeagues: adapters.sportLeagues,
    logger: app.log,
  });
  const leagueFeatureSwitchService = new LeagueFeatureSwitchService({ now: systemClock,
    leagues: adapters.leagues,
    switches: adapters.leagueFeatureSwitches,
    logger: app.log,
  });
  const leagueSetupGuideService = new LeagueSetupGuideService({ now: systemClock,
    guides: adapters.leagueSetupGuides,
    logger: app.log,
  });
  const squadService = new SquadService({ now: systemClock,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    leagueMemberships: adapters.leagueMemberships,
    users: adapters.users,
    standings: adapters.contestEntryStandings,
    membershipTransaction: adapters.membershipTransaction,
    logger: app.log,
  });
  const squadOwnerInvitationService = new SquadOwnerInvitationService({ now: systemClock,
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
    logger: app.log,
  });
  const contestExpansionService = new ContestExpansionService({
    contests: adapters.contests,
    leagues: adapters.leagues,
    expansions: adapters.contestExpansions,
    planEntitlements,
    entryWindow: contestService,
    readConfig: () => appSettings.get(BILLING_SETTINGS),
    expanded: createContestExpandedNotices(adapters, { email, appBaseUrl, logger: app.log }),
    logger: app.log,
  });

  // =========================================================================
  // Core plugins
  // =========================================================================
  app.register(requestReadMemo);
  app.register(requestJobStart);
  app.register(requestQueryUsage);
  app.register(swaggerPlugin);
  // Before every route, so each write route's handler runs in one unit of work (#3005).
  logUnitOfWorkFailuresTo(app.log);
  app.register(unitOfWorkRoutes, { prisma });
  // Before every route, so each id in a route path is a UUID checked before the route runs (#2863).
  app.register(idPathParametersPlugin);
  // The shared DTO components, once on the root: each route module's own registration then adds
  // nothing, so modules share one copy and one set of schema compilers (#2555).
  app.register(schemaComponentsPlugin);
  // Before every route, so it documents each one's session as it is declared (#2818).
  app.register(authGuard);
  // Right after the guard and before every route, so every route gets its role's limit (#3227).
  app.register(requestLimitPlugin);
  app.register(healthPlugin);
  // Reads this build's version-info.json: a build without one refuses to start.
  const versionService = new VersionService(readVersionInfo(), readAppEnv(), process.version);
  app.register(versionModule, { prefix: '/version', operationId: 'getRootVersion', versionService });
  app.register(etagPlugin, { now: systemClock });
  app.register(requestLoggingContext);
  app.setErrorHandler(globalErrorHandler);

  // =========================================================================
  // Auth (public routes — no JWT required)
  // =========================================================================
  // One sign-in and sign-up limit for every route that signs in or creates an account (#2404).
  const signInRateLimit = new SignInRateLimit({ now: systemClock, logger: app.log });
  app.register(authModule, { prefix: '/api/v1/auth', authService, passwordResetService, emailChangeUndoService, signInRateLimit });
  app.register(usersModule, { prefix: '/api/v1/users', userService, authService, paymentHistoryService, emailPreferences });
  app.register(versionModule, { prefix: '/api/v1/version', operationId: 'getVersion', versionService });

  const ingestionCallbacks: IngestionCallbacks = {
    async onEventDetail(detail: SportEventDetail, scope) {
      app.log.info({
        providerId: detail.providerId,
        eventExternalId: detail.externalId,
        sport: detail.sport,
        name: detail.name,
        startDate: detail.startDate.toISOString(),
        participantCount: detail.participants.length,
      }, 'Ingested event detail');
      const persisted = await ingestionPersistence.persistEventDetailWithDiagnostics(detail, scope);
      app.log.info({ persisted: persisted.value }, 'Persisted event detail');
      // Its games and then its tiers and prices follow in a job written with the field (#1952).
      return persisted;
    },
    async onLiveScores(result: LiveScoreResult, { providerId, sportEventId }) {
      app.log.info({
        category: result.category,
        providerId,
        sportEventId,
      }, 'Ingested live scores (typed LiveScoreResult)');
      return publishLiveScoreUpdate(result, { sportEventId }, {
        now: systemClock,
        prisma,
        ports: adapters,
        providerId,
        domainEvents,
        findings: syncFindings,
        logger: app.log,
        scoringFamilyForEvent,
        fieldCache: eventFieldCache,
      });
    },
  };

  const providerSyncRunLedger = new ProviderSyncRunLedger(adapters.providerSyncRuns, systemClock, app.log, syncFindings);
  // A synced draft event is released on its own once its ready checks pass, in its league's window (#1823).
  const sportEventAutoReleaseScheduler = new SportEventAutoReleaseScheduler({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    sportEvents: adapters.sportEvents,
    jobs: backgroundJobs,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  // Each championship year settles once past its settle date (#2666): the hourly check queues one
  // check job per due year (#2922), which queues each league's year end and then settles the year.
  const championshipYearSettleScheduler = new ChampionshipYearSettleScheduler({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    years: adapters.championshipYears,
    jobs: backgroundJobs,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  const championshipYearCheck = new ChampionshipYearCheck({
    now: systemClock,
    years: adapters.championshipYears,
    jobs: backgroundJobs,
    findings: syncFindings,
    logger: app.log.child({ module: 'championship.yearCheck' }),
  });
  const syncedFieldValuation = new SyncedFieldValuationService({
    sportEvents: adapters.sportEvents,
    tiers: sportEventServices.tiers,
    logger: app.log.child({ module: 'events.syncedFieldValuation' }),
  });
  // A field sync's follow-ups, in its job: a synced league's event takes its games once its field
  // is in (domain-model-concepts §1 *The sync owns events*, #1728), then its tiers and prices from that field (#1822, #1952).
  const syncedFieldFollowUps = new SyncedFieldFollowUps({
    providerGames: sportEventServices.providerGames,
    valuation: syncedFieldValuation,
    sportEvents: adapters.sportEvents,
    findings: syncFindings,
  });
  // Player ratings (#2028): the events sync asks them which weeks a short window still needs (#2030).
  const playerRatings = new PlayerRatingService({ now: systemClock,
    ratings: adapters.playerRatings,
    domainEvents,
    findings: syncFindings,
    logger: app.log,
  });
  // A sport league's events sync (#1819): the schedule and an admin's Sync now queue the same job.
  const leagueEventsSync = new LeagueEventsSync({
    now: systemClock,
    sportLeagues: adapters.sportLeagues,
    seasons: adapters.sportLeagueSeasons,
    seasonSchedule,
    firstGames: new SeasonFirstGameRead({ now: systemClock, seasons: adapters.sportLeagueSeasons, schedule: seasonSchedule, findings: syncFindings, logger: app.log }),
    ratingWindow: playerRatings,
    slotStatuses,
    seasonTeams: ingestionPersistence,
    sportEvents: sportEventServices.sportEvents,
    findings: syncFindings,
    runLedger: providerSyncRunLedger,
    jobs: backgroundJobs,
    logger: app.log,
  });
  // Each synced league's roster for its current Season (#2025), queued by the sync tick.
  const leagueRosterSync = new LeagueRosterSync({
    now: systemClock,
    sportLeagues: adapters.sportLeagues,
    seasons: adapters.sportLeagueSeasons,
    rosterSource: seasonSchedule,
    rosters: adapters.sportLeagueRosters,
    findings: syncFindings,
    runLedger: providerSyncRunLedger,
    domainEvents,
    logger: app.log,
  });
  // A league's box score read for some of its Games: the BOX_SCORES sync's and the rating backfill's (#2026, #2029).
  const gameBoxScoreSync = new GameBoxScoreSync({
    now: systemClock,
    sportLeagues: adapters.sportLeagues,
    providers: providerSettings,
    boxScoreSource: seasonSchedule,
    stats: adapters.gamePlayerStats,
    findings: syncFindings,
    domainEvents,
  });
  // An event's box scores for the Games a contest picking players covers (#2026), queued by the sync tick.
  const eventBoxScoreSync = new EventBoxScoreSync({
    sportLeagues: adapters.sportLeagues,
    boxScores: gameBoxScoreSync,
    runLedger: providerSyncRunLedger,
  });
  /** Whether a provider's plan includes player stats: its Provider row's `hasPlayerStats` (#2026). */
  const providerHasPlayerStats = (providerCode: ProviderCode) => providerSettings.byCode(providerCode)?.hasPlayerStats === true;
  // The one scheduler of provider syncs (#2009): each minute it queues the due syncs as jobs.
  const syncTick = new SyncTick({
    now: systemClock,
    unitOfWork: jobUnitOfWork,
    sportLeagues: adapters.sportLeagues,
    dueWork: adapters.syncDueWork,
    jobHistory: adapters.backgroundJobs,
    jobs: backgroundJobs,
    registry,
    schedule: ingestionConfigService,
    notifiedProviderCadence: () => notifiedProviderCadenceOf(providerSettings, providerWebhooks),
    quietAfterMs: providerLeagueQuietAfterMs(providerSettings),
    leagueSendsNotifications: providerLeagueSendsNotifications(providerSettings),
    statCorrectionHours: providerLeagueStatCorrectionHours(providerSettings),
    providerHasPlayerStats,
    jobLock,
    sweeps: lockedSweeps,
    logger: app.log,
  });
  // Each provider's clock-driven sync findings, one job per provider the tick queues (#2921).
  const providerFindingsCheck = new ProviderFindingsCheck({
    now: systemClock,
    sportLeagues: adapters.sportLeagues,
    dueWork: adapters.syncDueWork,
    registry,
    schedule: ingestionConfigService,
    quietAfterMs: providerLeagueQuietAfterMs(providerSettings),
    typicalGameMinutes: providerLeagueTypicalGameMinutes(providerSettings),
    providerHasPlayerStats,
    findings: syncFindings,
    logger: app.log.child({ module: 'ingestion.providerFindings' }),
  });
  // An event's field and scores syncs, whoever queued them: the tick, a webhook or Sync now.
  const eventSyncJobs = new EventSyncJobs({
    now: systemClock,
    sportEvents: adapters.sportEvents,
    feeds: new EventFeedSync(registry, ingestionCallbacks, systemClock, app.log),
    syncRuns: adapters.providerSyncRuns,
    syncRunLedger: providerSyncRunLedger,
    registry,
    schedule: ingestionConfigService,
    logger: app.log,
  });
  const ingestionService = new IngestionService({
    now: systemClock,
    registry,
    sportEvents: adapters.sportEvents,
    syncRuns: adapters.providerSyncRuns,
    sportLeagues: adapters.sportLeagues,
    providerSettings,
    webhooks: providerWebhooks,
    jobHistory: adapters.backgroundJobs,
    syncRunLedger: providerSyncRunLedger,
    jobs: backgroundJobs,
    logger: app.log,
  });
  // The task that runs the background work runs the job runner (#1186); a job it queues itself wakes
  // it, and one an API-only task queued is found by its poll.
  const gamePlayerScores = new GamePlayerScoreService({ now: systemClock,
    scores: adapters.gamePlayerScores,
    stats: adapters.gamePlayerStats,
    domainEvents,
  });
  // A league's player tier sets, built as each slot falls due (#2030).
  const playerTierSets = createPlayerTierSetService(adapters, { jobs: backgroundJobs, findings: syncFindings }, app.log);
  // The box scores a league's rating windows are missing (#2029), queued by a rating run that finds them.
  const ratingBoxScoreBackfill = new RatingBoxScoreBackfill({ now: systemClock,
    sportLeagues: adapters.sportLeagues,
    ratings: playerRatings,
    dueWork: adapters.syncDueWork,
    schedule: ingestionConfigService,
    jobHistory: adapters.backgroundJobs,
    providerIdOf: (code) => providerSettings.byCode(code)?.id,
    boxScores: gameBoxScoreSync,
    jobs: backgroundJobs,
  });
  // A provider switch's re-map (#2032), queued by a root admin before the switch.
  const providerRemap = new ProviderRemapService({
    now: systemClock,
    remap: adapters.providerRemap,
    sportLeagues: adapters.sportLeagues,
    schedule: seasonSchedule,
    findings: syncFindings,
    jobs: backgroundJobs,
    logger: app.log,
  });
  const backgroundJobRunner = new BackgroundJobRunner({ now: systemClock,
    jobs: adapters.backgroundJobs,
    unitOfWork: jobUnitOfWork,
    // A job given up after its leases kept lapsing fails the sync runs it left in progress (#1828).
    abandonedRuns: { failRunsOfJob: (job) => providerSyncRunLedger.failAbandonedRunsOfJob(job.id, submittedSyncRunIdsOf(job)) },
    handlers: {
      SYNC_EVENT_FIELD: (payload, context) => eventSyncJobs.run(ProviderSyncKind.FIELD, payload, context),
      SYNC_EVENT_SCORES: (payload, context) => eventSyncJobs.run(ProviderSyncKind.SCORES, payload, context),
      CONTEST_STARTED_EMAILS: (payload) => contestEmailJobs.contestStarted(payload),
      CONTEST_SETTLED_EMAILS: (payload) => contestEmailJobs.contestSettled(payload),
      CONTEST_EVENT_CHANGED_EMAILS: (payload) => contestEmailJobs.contestEventChanged(payload),
      CONTEST_REOPENED_EMAILS: (payload) => contestEmailJobs.contestReopened(payload),
      CONTEST_RESULTS_CORRECTED_EMAILS: (payload) => contestEmailJobs.contestResultsCorrected(payload),
      SETTLE_SLOT_CONTESTS: (payload) => eventLifecycleService.settleSlotContests(payload),
      SETTLE_CONTEST: settleContestJobHandler(contestSettlement),
      RESETTLE_SLOT_CONTESTS: (payload) => slotResettles.resettleSlotContests(payload),
      RESETTLE_CONTEST: (payload, context) => slotResettles.resettleContest(payload, context),
      CLOSE_RESETTLED_SLOT_FINDINGS: (payload) => slotResettles.closeResettledSlotFindings(payload),
      SETTLE_GAME_CONTESTS: (payload) => eventLifecycleService.settleFinishedGameContests(payload),
      SETTLE_GAME_CONTEST: (payload) => eventLifecycleService.settleGameContest(payload),
      REBUILD_LEADERBOARDS: rebuildLeaderboardsJobHandler({ snapshots: adapters.contestLeaderboardSnapshots, jobs: backgroundJobs, rebuilder: contestService }),
      SYNC_LEAGUE_EVENTS: (payload, context) => leagueEventsSync.run(payload, context),
      RELEASE_SPORT_EVENT: releaseSportEventJobHandler(sportEventServices.sportEvents),
      SYNC_EVENT_GAMES_AND_TIERS: (payload) => syncedFieldFollowUps.run(payload),
      ACTIVATE_EVENT_CONTESTS: (payload) => eventLifecycleService.activateEventContests(payload),
      RESOLVE_MAPPED_PARTICIPANT_FINDINGS: resolveMappedParticipantFindingsJobHandler(syncFindings),
      REFRESH_SLOT_TIEBREAKERS: (payload) => slotTiebreakers.refresh(payload.sportEventId),
      REFRESH_SEASON_SLOT_DATES: (payload) => seasonSlotDates.refreshFromGames(payload.sportEventId),
      REFRESH_EVENT_LOCKS: (payload) => lockTimes.refreshEventLocks(payload.sportEventId),
      RECHECK_EVENT_REMINDERS: recheckEventRemindersJobHandler(adapters.contests, systemClock),
      RECHECK_ALL_REMINDERS: recheckAllRemindersJobHandler(adapters.contests, systemClock),
      VOID_UNPLAYED_GAME_PICKS: voidUnplayedGamePicksJobHandler(gamePickVoids),
      REOPEN_VOIDED_ENTRY_WEEKS: reopenVoidedEntryWeeksJobHandler(gamePickVoids),
      TELL_SETTLED_EVENT_START: (payload) => sportEventServices.sportEvents.tellSettledStart(payload.sportEventId),
      SYNC_LEAGUE_ROSTER: (payload, context) => leagueRosterSync.run(payload, context),
      SYNC_EVENT_BOX_SCORES: (payload, context) => eventBoxScoreSync.run(payload, context),
      CHECK_PROVIDER_FINDINGS: (payload) => providerFindingsCheck.run(payload),
      REFRESH_SLOT_STATUS: (payload) => slotStatuses.refreshSlots(payload.sportEventId),
      REFRESH_EVENT_STATUS: (payload) => slotStatuses.refreshEvent(payload.sportEventId),
      REFRESH_SEASON_COMPETITION_STATUS: (payload) => seasonCompetitionStatuses.refreshCompetitions(payload),
      REFRESH_SEASON_PHASE_STATUS: (payload) => seasonCompetitionStatuses.refreshPhase(payload.seasonPhaseId),
      CLOSE_LEAGUE_CHAMPIONSHIP_YEAR: (payload) => championshipYears.closeJobYear(payload),
      CHECK_CHAMPIONSHIP_YEAR: (payload) => championshipYearCheck.checkJobYear(payload),
      YEAR_IN_REVIEW_EMAILS: (payload) => yearReviews.sendJobYear(payload),
      CROWN_DUE_CUPS: (payload) => cupCrowning.crownDueCups(payload),
      FLAG_CROWNED_CUP_CORRECTION: (payload) => cupCrowning.flagCrownedCupCorrection(payload),
      REMAP_PROVIDER: (payload) => providerRemap.run(payload),
      DRAW_SQUARES_BOARD: drawSquaresBoardJobHandler(squaresAutoDraws, app.log.child({ module: 'squares.autoDraw' })),
      CONTEST_ENTRY_REMINDERS: contestEntryRemindersJobHandler(entryReminders, systemClock),
      SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler(drawReceipts),
      LEAGUE_PLAN_PREVIEW_ENDING_EMAILS: planPreviewEndingJobHandler(planPreviewNotices, systemClock),
      LEAGUE_MEMBER_JOINED_EMAILS: memberJoinedNextDayJobHandler(memberJoined),
      LEAGUE_COMMISSIONER_NOTICES: commissionerNoticesJobHandler(commissionerNotices, systemClock),
      SPORT_EVENT_LIVE_STANDINGS: sportEventLiveStandingsJobHandler(liveStandings, systemClock),
      CONTEST_LIVE_STANDINGS: contestLiveStandingsJobHandler(liveStandings, systemClock),
      SPORT_EVENT_STILL_DRAFT_EMAILS: sportEventStillDraftEmailsJobHandler(draftEventNotices, systemClock),
      DRAW_SWEEPSTAKES: drawSweepstakesJobHandler(sweepstakesAutoDraws, syncFindings, app.log.child({ module: 'sweepstakes.autoDraw' })),
      SCORE_GAME_PLAYERS: async (payload) => {
        const counts = await gamePlayerScores.scoreGames(payload);
        return { changedCount: counts.rowsWritten, result: { ...counts } };
      },
      RATE_LEAGUE_PLAYERS: async (payload) => {
        const result = await playerRatings.rateLeague(payload.sportLeagueId);
        return { changedCount: result.ratingsChanged, result: { ...result } };
      },
      BACKFILL_RATING_BOX_SCORES: (payload, context) => ratingBoxScoreBackfill.run(payload, context),
      BUILD_PLAYER_TIER_SETS: buildPlayerTierSetsJobHandler(playerTierSets),
    },
    pollMs: readBackgroundJobPollMs(process.env),
    logger: app.log,
  });
  if (role.runsBackgroundWork) backgroundJobs.wakes(backgroundJobRunner);

  // =========================================================================
  // Domain modules (protected by auth-guard)
  // =========================================================================
  app.register(leaguesModule, {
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
  app.register(plansModule, {
    prefix: '/api/v1/plans',
    planEntitlements,
    readBillingConfig: () => appSettings.get(BILLING_SETTINGS),
  });
  app.register(billingModule, {
    prefix: '/api/v1/leagues/:id/billing',
    contestExpansionService,
    paymentHistoryService,
    leagueMemberships: adapters.leagueMemberships,
  });
  app.register(squadsModule, {
    prefix: '/api/v1/leagues/:id/squads',
    squadService,
    squadOwnerInvitationService,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
    squads: adapters.squads,
    squadMemberships: adapters.squadMemberships,
    squadOwnerInvitations: adapters.squadOwnerInvitations,
  });
  app.register(invitationsModule, { prefix: '/api/v1/invitations', invitationService, users: adapters.users });
  app.register(teamInvitationsModule, { prefix: '/api/v1/team-invitations', squadOwnerInvitationService, authService, signInRateLimit });
  // Every write here is refused in an inactive league (#2692): the service checks the contest it loads (`assertLeagueWritable`), at no extra query.
  const contestManagementService = createContestManagementService(adapters, app.log, planEntitlements, {
    domainEvents,
    cups: cupService,
    tiers,
    contestOpened: contestNotices,
  });
  app.register(contestsModule, {
    prefix: '/api/v1/leagues/:id/contests',
    planEntitlements,
    contestService,
    contestManagementService,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
  });
  app.register(contestManagementModule, {
    prefix: '/api/v1/leagues/:id/contest-management',
    contestManagementService,
    leaguePickerOrderReader: new LeaguePickerOrderReader({ favorites: adapters.leagueFavoriteSportLeagues, sports: adapters.sports }),
    leagueMemberships: adapters.leagueMemberships,
  });
  app.register(contestsByIdModule, {
    prefix: '/api/v1/contests',
    contestService,
    contests: adapters.contests,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
  });
  // A closed championship year needs PAST_YEARS on the routes that read one (#2021).
  app.register(cupsModule, { prefix: '/api/v1/leagues/:id/cups', planEntitlements, closedYears: adapters.leagueChampionshipYears, cupService, cups: adapters.cups, leagueMemberships: adapters.leagueMemberships });
  app.register(championshipModule, {
    prefix: '/api/v1/leagues/:id/championship',
    planEntitlements,
    closedYears: adapters.leagueChampionshipYears,
    championshipService,
    championshipCalendarService,
    leagueMemberships: adapters.leagueMemberships,
  });
  app.register(historyModule, { prefix: '/api/v1/leagues/:id/history', planEntitlements, closedYears: adapters.leagueChampionshipYears, historyService, leagueMemberships: adapters.leagueMemberships });
  app.register(contestConfigTemplatesModule, {
    prefix: '/api/v1/contest-config-templates',
    cdn,
    contestConfigTemplateService: new ContestConfigTemplateService(adapters.contestConfigTemplates, adapters.clutchCardOfferings, adapters.pollRanks, app.log),
  });
  // A sport league's public page (#1007): the events admin's overviews and the sport league routes.
  const sportLeaguePageService = new SportLeaguePageService({ now: systemClock, reader: adapters.sportLeaguePages, webhookProviderIds });
  app.register(eventsModule, {
    prefix: '/api/v1/events',
    ingestionService,
    eventFieldCache,
    cdn,
    sportEventServices,
    sportLeaguePageService,
    seasonSlotGamesService: new SeasonSlotGamesService({
      seasons: adapters.sportLeagueSeasons,
      seasonSchedule,
      findings: adapters.providerSyncFindings,
      logger: app.log.child({ module: 'events.slot-games' }),
    }),
    seasonSlotWindowService: new SeasonSlotWindowService({
      seasons: adapters.sportLeagueSeasons,
      domainEvents,
      logger: app.log.child({ module: 'events.slot-window' }),
    }),
    slotTiebreakers,
    slotStatuses,
    slotResettles,
  });
  app.register(sportsModule, { prefix: '/api/v1/sports', sports: adapters.sports });
  app.register(sportLeaguesModule, {
    prefix: '/api/v1/sport-leagues',
    cdn,
    eventFieldCache,
    sportLeagueService: sportEventServices.sportLeagues,
    sportLeagueOverviewService: new SportLeagueOverviewService({ now: systemClock, reader: adapters.sportLeagueOverviews }),
    sportLeaguePageService,
    seasonAdminService: new SeasonAdminService({ now: systemClock, seasons: adapters.sportLeagueSeasons, domainEvents, logger: app.log }),
  });
  const profiles = createProfileServices(adapters, app.log);
  app.register(platformTierProfilesModule, { prefix: '/api/v1/tier-profiles', platformTierProfiles: profiles.platformTierProfiles });
  app.register(platformPricingProfilesModule, { prefix: '/api/v1/pricing-profiles', platformPricingProfiles: profiles.platformPricingProfiles });
  app.register(platformScoringProfilesModule, { prefix: '/api/v1/scoring-profiles', platformScoringProfiles: profiles.platformScoringProfiles });
  app.register(platformRatingProfilesModule, { prefix: '/api/v1/rating-profiles', platformRatingProfiles: profiles.platformRatingProfiles });
  app.register(platformPointsProfilesModule, { prefix: '/api/v1/points-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  app.register(championshipYearsAdminModule, { prefix: '/api/v1/championship-years', championshipYearsAdmin: new ChampionshipYearAdminService({ now: systemClock, years: adapters.championshipYears }) });
  app.register(platformChampionshipProfilesModule, { prefix: '/api/v1/championship-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  app.register(eventPagesModule, { prefix: '/api/v1/event-pages', eventPageService });
  app.register(participantsModule, { prefix: '/api/v1/participants', participantService, eventFieldCache });
  app.register(platformModule, { prefix: '/api/v1/platform', ingestionConfigService, platformSettingsService, cdn });
  app.register(emailTestModule, { prefix: '/api/v1/platform/email', emailTest });
  app.register(systemEmailModule, { prefix: '/api/v1/platform/emails', systemEmails });
  const activity = new ActivityService({ now: systemClock,
    jobs: adapters.backgroundJobs,
    retries: backgroundJobs,
    syncRuns: adapters.providerSyncRuns,
    sportEvents: adapters.sportEvents,
    sportLeagues: adapters.sportLeagues,
  });
  app.register(ingestionModule, {
    prefix: '/api/v1/ingestion',
    ingestionService,
    providerRegistry: registry,
    leagueEventsSync,
    providerRemap,
    activity,
    providerSettings: new ProviderSettingsService({ repository: adapters.providerSettings, store: providerSettings, webhooks: providerWebhooks, logger: app.log }),
  });
  app.register(syncFindingsModule, { prefix: '/api/v1/ingestion/sync-findings', syncFindings });
  app.register(upcomingStartsModule, { prefix: '/api/v1/ingestion/upcoming-starts', upcomingStarts: new UpcomingStartsService({ reader: adapters.upcomingStarts, findings: syncFindings, now: systemClock }) });
  app.register(activityModule, { prefix: '/api/v1/activity', activity });
  app.register(customersModule, {
    prefix: '/api/v1/customers',
    customers: new CustomerService({ now: systemClock, reader: adapters.customers, logger: app.log }),
  });
  app.register(clientLogsModule, { prefix: '/api/v1/client-logs', clientLogService: new ClientLogService({ logger: app.log, now: systemClock }) });
  app.register(providerWebhooksModule, {
    prefix: '/api/v1/provider-webhooks',
    now: systemClock,
    notifications: new ProviderNotificationService({
      now: systemClock,
      sportEvents: adapters.sportEvents,
      games: adapters.sportEventRoundMatchGames,
      sportLeagues: adapters.sportLeagues,
      findings: syncFindings,
      jobs: backgroundJobs,
      logger: app.log,
    }),
    webhooks: providerWebhooks,
    providerSettings,
  });
  app.register(emailEventsModule, {
    prefix: '/api/v1/email',
    deliveryEvents,
    verifier: new SnsMessageVerifier({ now: systemClock }),
    topicArn: readSesEventsTopicArn(),
  });
  app.register(emailUnsubscribeModule, { prefix: '/api/v1/email', preferences: emailPreferences });

  // =========================================================================
  // Draft module
  // =========================================================================
  app.register(selectionsModule, {
    prefix: '/api/v1/selections',
    selectionService,
    predictionService,
    squaresService,
    contests: adapters.contests,
    leagues: adapters.leagues,
    leagueMemberships: adapters.leagueMemberships,
  });
  app.register(pickPreviewModule, { prefix: '/api/v1/leagues/:id/pick-preview', selectionService, predictionService, leagueMemberships: adapters.leagueMemberships });

  // =========================================================================
  // Lifecycle hooks
  // =========================================================================
  app.addHook('onReady', async () => {
    if (isOpenApiExport) {
      return;
    }
    bootPhasesMs.routesCompiled = Math.round(performance.now());

    // Settings load before the server reports ready, so nothing serves the code defaults in
    // place of a stored value; the background refresh then carries other tasks' saves here.
    await appSettings.load();
    appSettings.start();
    // The provider rows load before any provider is called; a change of enable or the
    // leagues read takes effect when the task next starts, the rest on the next read (#1997).
    await providerSettings.load();
    providerSettings.start();
    bootPhasesMs.settingsLoaded = Math.round(performance.now());
    registerConfiguredProviders(registry, providerSettings, process.env, app.log, options.buildSportDataProviders, (code) => providerRateLimits.observerFor(code));
    providerWebhooks.warnFlagsWithoutSecret(app.log);

    // An API-only task (#1186) serves requests and leaves everything below to the worker.
    if (!role.runsBackgroundWork) {
      app.log.info({ action: 'taskRole.apiOnly' }, 'Serving requests only; the worker runs the background work');
      return;
    }

    // A Provider's webhooks switched on with no signing secret here is an ERROR finding on each
    // league it syncs (#1999); setting the secret resolves it on the next start.
    // Not essential to starting: a failure is logged, and the schedulers below still start.
    try {
      const syncedLeagues = await adapters.sportLeagues.findEventSynced();
      await jobUnitOfWork.run(() => syncFindings.checkWebhookSecrets({
        syncedLeagues,
        isMissingSecret: (provider) => providerWebhooks.isFlagWithoutSecret(provider),
      }));
    } catch (err) {
      app.log.error({ action: 'ingestion.syncFinding.webhookCheckFailed', err }, 'Checking provider webhook secrets for sync findings failed');
    }

    // Ingestion
    if (process.env.AUTO_START_SCHEDULER !== 'false') {
      syncTick.start();
    }

    // Admin-managed event lifecycle (plans/124 §3.6) — always runs; it is
    // platform-wide and not gated by AUTO_START_SCHEDULER, which controls
    // only provider-sync loops.
    eventLifecycleScheduler.start();
    app.log.info('Event lifecycle scheduler started');

    // The automatic squares draw always runs, like the lifecycle sweep: it follows game times, not a provider.
    squaresAutoDrawScheduler.start();
    sweepstakesAutoDrawScheduler.start();

    // The automatic event release always runs, like the lifecycle sweep: each league's window turns it on or off.
    sportEventAutoReleaseScheduler.start();
    championshipYearSettleScheduler.start();

    // The clock-driven emails always run, each on its own timer, as the lifecycle sweep does.
    for (const scheduler of dueNotificationsSchedulers) scheduler.start();

    // The email outbox's sender always runs: every email waits in the outbox for it.
    emailSender.start();

    // Retention always runs, like the lifecycle sweep: nothing about it depends on a provider.
    nightlyCleanupScheduler.start();

    // The job runner always runs: every queued job waits for it.
    backgroundJobRunner.start();
  });

  app.addHook('onClose', async () => {
    appSettings.stop();
    providerSettings.stop();
    syncTick.stop();
    eventLifecycleScheduler.stop();
    squaresAutoDrawScheduler.stop();
    sweepstakesAutoDrawScheduler.stop();
    sportEventAutoReleaseScheduler.stop();
    championshipYearSettleScheduler.stop();
    for (const scheduler of dueNotificationsSchedulers) scheduler.stop();
    emailSender.stop();
    nightlyCleanupScheduler.stop();
    // Stops claiming and lets the jobs in flight finish briefly; a lapsed lease re-runs the rest.
    await backgroundJobRunner.stop();
    // The rate-limit findings already queued are written before the database connection closes.
    await providerRateLimits.settled();
    // Closing the lock connection releases this task's job locks for another task to take.
    await jobLock.close();
    await prisma.$disconnect();
  });

  return app;
}

async function start(): Promise<void> {
  const app = buildApp();
  bootPhasesMs.appBuilt = Math.round(performance.now());
  const port = readListenPort();

  try {
    await app.listen({ port, host: '0.0.0.0' });
    bootPhasesMs.listening = Math.round(performance.now());
    app.log.info({ action: 'boot.phases', phasesMs: bootPhasesMs }, 'Booted: milliseconds since the process started at each step');
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (
  process.env.OPENAPI_EXPORT !== 'true'
  && process.env.POOLMASTER_DISABLE_AUTO_START !== 'true'
) {
  void start();
}

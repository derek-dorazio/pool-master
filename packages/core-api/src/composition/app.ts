/**
 * The one place the app is assembled (#3004): every service, every job type's handler and every
 * scheduler, built once from the owners' readers and writers, and every plugin and route module registered on `app`.
 * It starts nothing. `index.ts` calls it with the real edges and starts the listener, the job
 * runner and the schedulers; the integration tests call it with their own edges, so the app a test
 * drives is the app that ships.
 */

// Core plugins
import { healthPlugin } from '../plugins/health';
import { swaggerPlugin } from '../plugins/swagger';
import { idPathParametersPlugin } from '../plugins/id-path-parameters';
import { schemaComponentsPlugin } from '../plugins/schema-components';
import { authGuard } from '../plugins/auth-guard';
import { etagPlugin } from '../plugins/etag-support';
import { requestLoggingContext } from '../plugins/request-logging-context';
import { requestReadMemo } from '../plugins/request-read-memo';
import { unitOfWorkRoutes } from '../plugins/unit-of-work';
import { logUnitOfWorkFailuresTo, type AppDatabase } from '../core/unit-of-work';
import { requestJobStart } from '../plugins/request-job-start';
import { requestQueryUsage } from '../plugins/request-query-usage';
import { answerErrorsWith } from '../core/error-handler';
import { apiErrorDefinitions, jobScheduleDefinitions } from './definitions';
import { allowsTestData, type SystemConfig } from '../core/config';
import { lockedSweeps } from '../core/locked-sweep';
import { cdnInvalidatorTuning } from './cdn-tuning';
import { emailOutboxTuning } from './email-outbox-tuning';
import { unitOfWorkLimits } from './unit-of-work-limits';
import { NightlyCleanupScheduler } from '../core/nightly-cleanup';
import { type LeagueMembershipCache } from '../core/league-membership-cache';

// Domain modules (core-api)
import { authModule } from '../modules/auth/routes';
import { type SignInRateLimit } from '../modules/auth/sign-in-rate-limit';
import { RefreshTokenRetention } from '../modules/auth/refresh-token-retention';
import { AbandonedDraftRetention } from '../modules/contests/abandoned-draft-retention';
import { leaguesModule } from '../modules/leagues/routes';
import { squadsModule } from '../modules/squads/routes';
import { invitationsModule } from '../modules/invitations/routes';
import { teamInvitationsModule } from '../modules/team-invitations/routes';
import { contestsModule, contestsByIdModule } from '../modules/contests/routes';
import { cupsModule } from '../modules/cups/routes';
import { championshipModule } from '../modules/championship/routes';
import { championshipYearsAdminModule } from '../modules/championship/year-admin-routes';
import { ChampionshipYearAdminService } from '../modules/championship/year-admin-service';
import { historyModule } from '../modules/history/routes';
import { PaymentHistoryService } from '../modules/billing/payment-history-service';
import { ContestExpansionService } from '../modules/billing/contest-expansion-service';
import { LeagueService } from '../modules/leagues/service';
import { InvitationService } from '../modules/leagues/invitation-service';
import { MemberService } from '../modules/leagues/member-service';
import { MemberDirectoryService } from '../modules/leagues/member-directory-service';
import { CreateContestMenuReader } from '../modules/contest-management/create-contest-menu';
import { LeagueEventEmailSettingsService } from '../modules/leagues/event-email-settings-service';
import { LeagueSettingsService } from '../modules/leagues/league-settings-service';
import { LeagueChampionshipSettingsService } from '../modules/leagues/championship-settings-service';
import { LeagueFeatureSwitchService } from '../modules/leagues/feature-switch-service';
import { LeagueSetupGuideService } from '../modules/leagues/setup-guide-service';
import { LeaguePlanService } from '../modules/plans/league-plan-service';
import { moveEndedPlansToFreeJobHandler } from '../modules/plans/move-ended-plans-job';
import { clearEventPagesJobHandler } from '../modules/event-pages/clear-event-pages-job';
import { raiseParticipantEventVersionsJobHandler } from '../modules/events/participant-event-versions-job';
import { SquadService } from '../modules/squads/service';
import { SquadOwnerInvitationService } from '../modules/squads/owner-invitation-service';
import { YearReviewService } from '../modules/history/year-review-service';
import { contestManagementModule } from '../modules/contest-management/routes';
import { ReadCache, type KeptRead } from '../core/read-cache';
import type { ProviderLiveScores } from '../modules/ingestion/core/provider-interface';
import type { ContestConfigTemplateChoiceDto, ContestConfigTemplateDto } from '@poolmaster/shared/dto';
import type { SportLeagueListResponse, SportListResponse } from '@poolmaster/shared/dto/sport-catalog.dto';
import type { EventPageReadView, EventPageView } from '../modules/event-pages/service';
import { contestConfigTemplatesModule } from '../modules/contest-config-templates/routes';
import { contestTypeDefinitionsModule } from '../modules/contest-type-definitions/routes';
import { ContestTypeDefinitionService } from '../modules/contest-type-definitions/service';
import { pricingProfilesModule } from '../modules/pricing-profiles/routes';
import { PricingProfileDefinitionService } from '../modules/pricing-profiles/service';
import { eventsModule } from '../modules/events/routes';
import { SeasonSlotDatesService } from '../modules/events/season-slot-dates-service';
import { SlotTiebreakerService } from '../modules/events/slot-tiebreaker-service';
import { EventDerivations, EventResults } from '../modules/events/event-derivations';
import { refreshEventDerivationsJobHandler } from '../modules/events/event-derivations-job';
import { ChampionshipYearCloseService } from '../modules/championship/year-close-service';
import { ChampionshipYearSettleScheduler } from '../modules/championship/year-settle-service';
import { ChampionshipYearCheck } from '../modules/championship/year-check-service';
import { CupCrowningService } from '../modules/cups/cup-crowning-service';
import { ProviderRemapService } from '../modules/ingestion/remap/provider-remap-service';
import { createEventPageService } from '../modules/event-pages/wiring';
import { ChampionshipCalendarService } from '../modules/championship/calendar-service';
import { sportsModule } from '../modules/sports/routes';
import { sportLeaguesModule } from '../modules/sport-leagues/routes';
import { platformChampionshipProfilesModule, platformPointsProfilesModule, platformLockProfilesModule, platformRatingProfilesModule, platformScoringProfilesModule, platformTierProfilesModule } from '../modules/profiles/routes';
import { createProfileServices } from '../modules/profiles/wiring';
import { eventPagesModule } from '../modules/event-pages/routes';
import { participantsModule } from '../modules/participants/routes';
import { usersModule } from '../modules/users/routes';
import { platformModule } from '../modules/platform/routes';
import { IngestionConfigService } from '../modules/platform/ingestion-config-service';
import { AppSettingsService } from '../modules/platform/app-settings-service';
import { SETTINGS_GROUPS } from '../modules/platform/settings-groups';
import { PlatformSettingsService } from '../modules/platform/platform-settings-service';
import { ingestionModule } from '../modules/ingestion/routes';
import { providerWebhooksModule } from '../modules/ingestion/provider-webhook-routes';
import { ProviderNotificationService } from '../modules/ingestion/provider-notifications';
import { GamePlayerScoreService } from '../modules/player-scores/game-player-score-service';
import { RatingBoxScoreBackfill } from '../modules/player-ratings/rating-box-score-backfill';
import { PlayerRatingService } from '../modules/player-ratings/player-rating-service';
import { notifiedProviderCadenceOf } from '../modules/ingestion/notified-provider-cadence';
import { JobSchedule, JobStartedAs, ProviderCode } from '@poolmaster/shared/domain';
import { ProviderWebhookSwitch } from '../modules/ingestion/provider-webhook-switch';
import { providerLookupOf } from '../modules/ingestion/provider-lookup';
import { IngestionService } from '../modules/ingestion/ingestion-service';
import { plansModule } from '../modules/plans/routes';
import { createPlanEntitlements } from '../modules/plans/wiring';
import { PLAN_SETTINGS } from '../modules/plans/plan-settings';
import { BILLING_SETTINGS } from '../modules/billing/billing-settings';
import { billingModule } from '../modules/billing/routes';
import { PrismaUnitOfWork } from '../adapters';
import { clientLogsModule } from '../modules/client-logs/routes';
import { ClientLogService } from '../modules/client-logs/service';
import { versionModule } from '../modules/version/routes';
import { VersionService } from '../modules/version/service';
import { createSessionCookies } from '../core/session-cookies';
import { readVersionInfo } from '../core/version-info';

// Draft module
import { selectionsModule } from '../modules/selections/routes';
import { pickPreviewModule } from '../modules/selections/preview-routes';
import { writePlayerFieldRows } from '../modules/ingestion/persistence/player-field-rows';

// Ingestion module
import { type ProviderRegistry, type IngestionCallbacks, type SportEventDetail, EventFeedSync, publishLiveScoreUpdate } from '../modules/ingestion/core';
import { IngestionPersistence } from '../modules/ingestion/persistence/ingestion-persistence';
import { createEventGamesReader, createEventLifecycleService, createGameResultsReader, createPlayerTierSetService, createSlotTiebreakerReader, createSportEventServices } from '../modules/events/wiring';
import { DomainEvents } from '../modules/domain-events';
import { EventLifecycleScheduler } from '../modules/events/event-lifecycle-scheduler';
import { SquaresAutoDrawScheduler } from '../modules/selections/squares-auto-draw-scheduler';
import { drawSquaresBoardJobHandler } from '../modules/selections/squares-draw-job-handler';
import { SweepstakesAutoDrawScheduler } from '../modules/selections/sweepstakes-auto-draw-scheduler';
import { drawSweepstakesJobHandler } from '../modules/selections/sweepstakes-draw-job-handler';
import { sweepstakesDrawReceiptsJobHandler } from '../modules/selections/draw-receipts-job-handler';
import { SportEventAutoReleaseScheduler } from '../modules/events/sport-event-auto-release-scheduler';
import { releaseSportEventJobHandler } from '../modules/events/release-sport-event-job';
import { reopenVoidedEntryWeeksJobHandler, voidUnplayedGamePicksJobHandler } from '../modules/selections/void-game-picks-job';
import { ProviderSeasonScheduleReader } from '../modules/events/provider-season-schedule-reader';
import { SyncTick } from '../modules/ingestion/sync-tick';
import { ProviderFindingsCheck } from '../modules/ingestion/findings/provider-findings-check';
import { SeasonFirstGameRead } from '../modules/events/season-first-game-read';
import { LeagueEventsSync } from '../modules/events/league-events-sync';
import { WeekPollSync } from '../modules/events/week-poll-sync';
import { LeagueRosterSync } from '../modules/ingestion/roster/league-roster-sync';
import { EventBoxScoreSync } from '../modules/ingestion/stats/event-box-score-sync';
import { FetchingJobRunMarks } from '../modules/ingestion/persistence/provider-sync-run-ledger';
import { GameBoxScoreSync } from '../modules/ingestion/stats/game-box-score-sync';
import { activityModule } from '../modules/activity/routes';
import { activityJobModule } from '../modules/activity/job-routes';
import { requestLimitPlugin } from '../plugins/request-limit';
import { clientLogTuning } from './request-limit-tuning';
import { ActivityService } from '../modules/activity/activity-service';
import { customersModule } from '../modules/customers/routes';
import { CustomerService } from '../modules/customers/customer-service';
import { SyncedFieldValuationService } from '../modules/events/synced-field-valuation';
import { EventDetailWrite } from '../modules/ingestion/persistence/event-detail-write';
import {
  createContestEmailJobs,
  createContestExpandedNotices,
  createContestNotices,
  createEntryReceipts,
  createDraftEventNotices,
  createSlotResettleNotices,
  createDueNotificationSweeps,
  createEntryReminders,
  createCommissionerNotices,
  createLiveStandings,
  createMemberJoinedNotices,
  createPlanPreviewNotices,
  dueNotificationsSchedulersOf,
} from '../modules/notifications';
import { SyncRunDetailsRetention, SyncRunRetention } from '../modules/ingestion/persistence/sync-run-retention';
import { ProviderDocumentRetention } from '../modules/ingestion/persistence/provider-document-retention';
import { SyncFindingRetention } from '../modules/ingestion/findings/sync-finding-retention';
import { CurrentSeasonRecompute } from '../modules/sport-catalog/current-season-recompute';
import { syncFindingsModule } from '../modules/ingestion/findings/routes';
import { findingsModule } from '../modules/ingestion/findings/findings-routes';
import { FindingsService } from '../modules/ingestion/findings/findings-service';
import { AdminOverrideActions, storedFactAccesses } from '../modules/admin-overrides/admin-override-actions';
import { adminOverridesModule } from '../modules/admin-overrides/routes';
import { createAdminOverrideFactAccesses } from '../modules/events/admin-override-fact-access';
import { SeasonScheduleStateService } from '../modules/sport-catalog/season-schedule-state-service';
import { AdminOverrideEntries } from '../modules/admin-overrides/admin-entry';
import { upcomingStartsModule } from '../modules/ingestion/upcoming-starts-routes';
import { UpcomingStartsService } from '../modules/ingestion/upcoming-starts-service';
import { resolveMappedParticipantFindingsJobHandler } from '../modules/ingestion/findings/mapped-participant-findings-job';
import { ProviderRateLimitWatch } from '../modules/ingestion/findings/provider-rate-limit-watch';
import { createContestEntryStandingService, createContestService, createContestSettlementService } from '../modules/contests/wiring';
import { createContestManagementService, createContestOpeningReader, createNoticeOfferingsReader } from '../modules/contest-management/wiring';
import type { ContestEventList } from '../modules/contest-management/event-list';
import { ContestConfigTemplateService, type ContestTypeCatalog } from '../modules/contest-config-templates/service';
import { SportLeagueSetupChecksService } from '../modules/sport-catalog/sport-league-setup-checks';
import { SportLeagueOverviewService } from '../modules/sport-catalog/sport-league-overview';
import { SeasonAdminService } from '../modules/sport-catalog/season-admin-service';
import { NewestProviderDocumentReader } from '../modules/ingestion/newest-provider-document';
import { SampleProviderDocumentReader } from '../modules/ingestion/sample-provider-document';
import { ProviderIdentityMappingService } from '../modules/ingestion/provider-identity-mapping-service';
import { buildPlayerTierSetsJobHandler } from '../modules/events/player-tier-sets-job';
import { planPreviewEndingJobHandler } from '../modules/notifications/plan-preview-ending-job-handler';
import { memberJoinedAtOnceJobHandler, memberJoinedNextDayJobHandler } from '../modules/notifications/member-joined-job-handler';
import { joinWelcomeJobHandler } from '../modules/leagues/join-welcome-job';
import { commissionerNoticeJobHandler, commissionerNoticesJobHandler, commissionerNoticesPageJobHandler } from '../modules/notifications/commissioner-notices-job-handler';
import { recheckRemindersJobHandler } from '../modules/notifications/recheck-reminders-job';
import { EntryReminderSends } from '../modules/notifications/entry-reminder-sends';
import { contestEntryRemindersJobHandler, sendContestEntryReminderJobHandler } from '../modules/notifications/entry-reminders-job-handler';
import { contestLiveStandingsJobHandler, contestStandingsMomentJobHandler, sportEventLiveStandingsJobHandler } from '../modules/notifications/live-standings-job-handler';
import { sportEventStillDraftEmailsJobHandler } from '../modules/notifications/draft-event-notices-job-handler';
import { scoringFamilyForEvent } from '../modules/scoring-families';
import {
  EMAIL_SETTINGS,
  createEmailOutbox,
  } from '../modules/email';
import { emailEventsModule } from '../modules/email/email-events-routes';
import { emailUnsubscribeModule } from '../modules/email/email-unsubscribe-routes';
import { emailTestModule } from '../modules/email/email-test-routes';
import { systemEmailModule } from '../modules/email/system-email-routes';
import {
  BackgroundJobRetention,
  } from '../modules/background-jobs';
import type { FastifyInstance } from 'fastify';
import type { Clock } from '../core/clock';
import type { JobLock } from '../core/job-lock';
import type { CdnInvalidator } from '../core/cdn-invalidator';
import type { JobStarts } from '../core/job-start';
import type { TaskRolePlan } from '../core/task-role';
import type { EmailEventsModuleOptions } from '../modules/email/email-events-routes';
import { finalBoxScoreWaitTuning } from './feed-tuning';
import type { Owners } from './owners';
import {
  buildLeagueDelete,
  buildAccountServices,
  buildBackgroundJobQueue,
  buildContestEntryPickService,
  buildChampionshipService,
  buildCupService,
  buildHistoryService,
  buildEventSyncJobs,
  buildLockTimeService,
  buildParticipantService,
  buildParticipantFactEntries,
  buildPredictionService,
  modulePorts,
  buildProviderDocumentService,
  buildProviderSettingsService,
  buildProviderSyncFindingService,
  buildProviderSyncRunLedger,
  buildSeasonCompetitionStatusService,
  buildSeasonSlotGamesService,
  buildUnplacedGamesRead,
  buildSeasonSlotWindowService,
  buildSelectionService,
  buildEntryPickChangeService,
  buildSlotResettleService,
  buildSlotStatusService,
  buildAdminSlotStatusService,
  buildAdminOverrideOffers,
  buildSportEventTierService,
  buildSportLeaguePageService,
  buildProviderDocumentScopes,
  buildSquaresService,
} from './services';
import type { BackgroundJobHandlers } from '../modules/background-jobs';

/**
 * What the app takes from outside itself. Every edge is required: none has a default and none is a
 * test switch, so the caller says what each is.
 */
export interface AppEdges {
  /** The app's client, for the services whose own queries #3004's B4 still has to move behind ports. */
  readonly prisma: AppDatabase;
  readonly now: Clock;
  /** Every system tuning value, credential and deployment setting, read once at start; each module is handed its part here (#4468). */
  readonly config: SystemConfig;
  /**
   * The app's one job start scope (#1861, #3152): what a queued job records as having started it.
   * Only the entry points open it here (the request plugin, the sweeps), the runner beside it,
   * and the job queue reads it; no service is given it.
   */
  readonly jobStarts: JobStarts;
  /** Whether this task runs the background work. */
  readonly role: TaskRolePlan;
  /** The sport data providers' adapters, registered by the caller once their rows are read. */
  readonly providerRegistry: ProviderRegistry;
  readonly signInRateLimit: SignInRateLimit;
  readonly jobLock: JobLock;
  readonly cdn: CdnInvalidator;
  /** How email delivery events from SNS are verified, which topic they come from and how a subscription is confirmed. */
  readonly emailEvents: Pick<EmailEventsModuleOptions, 'verifier' | 'topicArn' | 'confirmSubscription'>;
  /** The caches the adapters were built with, shared with the services and routes that forget them. */
  readonly leagueMembershipCache: LeagueMembershipCache;
}

export function composeApp(app: FastifyInstance, owners: Owners, edges: AppEdges) {
  const { prisma, now, leagueMembershipCache } = edges;
  const { tuning, credentials, deployment } = edges.config;
  const { appBaseUrl, environment } = deployment;
  // What a module factory that reads ports by name is handed (#3975).
  const ports = modulePorts(owners);
  // How many teams a league's weekly poll ranks: one reader, joined from two owners' answers (#3975).
  const { leaguePollSizes } = ports;
  const limits = unitOfWorkLimits(tuning);
  // Every sweep and job runs its writes in one unit of work (#3005).
  const jobUnitOfWork = new PrismaUnitOfWork(prisma, limits.job);
  // And every write route's handler runs in one (#3005).
  const routeUnitOfWork = new PrismaUnitOfWork(prisma, limits.request);

  // The provider adapters are registered once as the task starts; each piece of work reads the provider rows it needs (#1997, #3383).
  const registry = edges.providerRegistry;
  const providerWebhooks = new ProviderWebhookSwitch(ports.providerSettings, { [ProviderCode.BALLDONTLIE]: credentials.balldontlieWebhookSecret });
  const providers = providerLookupOf(ports.providerSettings, registry);
  // Whether this environment allows made-up test data (#3282): read once, as the environment is.
  const testDataAllowed = allowsTestData(environment);
  // One reader of each provider's season schedule, rosters and box scores (B4c moves its Prisma reads to an adapter).
  const seasonSchedule = new ProviderSeasonScheduleReader({ syncs: ports.sportLeagueSyncs, definitionMappings: owners.ingestion.providerDefinitionMappings, seasons: owners.sportCatalog.sportLeagueSeasons }, registry);
  const appSettings = new AppSettingsService({
    repository: ports.platformRuntimeConfig,
    groups: SETTINGS_GROUPS,
    environment,
    logger: app.log,
    refreshIntervalMs: tuning.checkEvery.fastMs,
  });
  // The one reader of PLAN_CONFIG: what each league's plan allows (#944).
  const planEntitlements = createPlanEntitlements(ports, () => appSettings.get(PLAN_SETTINGS));
  // One email outbox for the whole app; EMAIL_CONFIG and the league's plan decide on every email whether it is queued.
  const { email, sender: emailSender, deliveryEvents, preferences: emailPreferences, test: emailTest, retention: emailRetention, systemEmails } = createEmailOutbox({
    ports,
    delivery: owners.email.emailDelivery,
    unitOfWork: routeUnitOfWork,
    readConfig: () => appSettings.get(EMAIL_SETTINGS),
    planEntitlements,
    deployment,
    logger: app.log,
    wakesSender: edges.role.runsBackgroundWork,
    tuning: emailOutboxTuning(tuning),
    jwtSecret: credentials.jwtSecret,
    smtpLogin: credentials.smtpLogin,
  });
  // Work a request hands off rather than waits for (#1439): queued here, run by the runner below.
  // Each job records what started it: the request, sweep or job's handler under way (#1861).
  // A sync job is keyed to its Provider row from the settings the task holds (#2040).
  // Every sweep's run opens the job start scope as SCHEDULE (#3152).
  const sweeps = lockedSweeps(edges.jobStarts, { recheckMs: tuning.checkEvery.fastMs });
  // The job queue's three doors (#4529): each stamps the jobs built through it with why they were
  // queued, and each holder below is handed the door that is true of the jobs it queues. There is
  // no door without a reason, so nothing here has a default to fall back on.
  const followUpJobs = buildBackgroundJobQueue(ports, { now, currentStart: () => edges.jobStarts.current(), startedAs: JobStartedAs.FOLLOW_UP });
  /** A schedule's own door: it states a run of that schedule and builds only the job types the schedule's definition lists. */
  const scheduleJobs = (schedule: JobSchedule) => followUpJobs.forSchedule(jobScheduleDefinitions.definitionOf(schedule));
  const ownRequestJobs = followUpJobs.as(JobStartedAs.OWN_REQUEST);
  // The app's one tier service (#3004): contests, selections, notices and the event admin read tiers through it.
  const tiers = buildSportEventTierService(ports, {
    now,
    logger: app.log,
  });
  const contestNotices = createContestNotices(ports, { email, jobs: followUpJobs, appBaseUrl, logger: app.log, tiers });
  // A contest going live or completing queues its league's email as a job (#1387).
  const contestEmailJobs = createContestEmailJobs(ports, { notices: contestNotices, logger: app.log, readEmailConfig: () => appSettings.get(EMAIL_SETTINGS) });
  // The one contest service (#3004): the contest routes, entry receipts, cups and the leaderboards.
  const contestService = createContestService(ports, app.log, { planEntitlements, tiers, email, appBaseUrl, cache: tuning.cache });
  // What follows each change (#1946): built once, with every dependency its handlers need.
  const domainEvents = new DomainEvents({
    queue: followUpJobs,
    sportEventChanged: contestNotices,
  });
  // The one participant service (#3004): the participants routes and the sync findings' resolution.
  const participantService = buildParticipantService(ports, { domainEvents, now, logger: app.log.child({ module: 'participants.service' }) });
  // A participant's name, nationality and status: their one writer, which the override actions write through (#3285).
  const participantFactEntries = buildParticipantFactEntries(ports, domainEvents, now);
  // Which actions a root admin override offers now (#3349): one rule for the override's read and its Findings rows.
  const adminOverrideOffers = buildAdminOverrideOffers(ports, now);
  // The one list of problems the sync found (#1999); the sync raises them, Findings lists them.
  const syncFindings = buildProviderSyncFindingService(ports, {
    offers: adminOverrideOffers,
    now,
    providers: ports.providerSettings,
    participants: participantService,
    jobs: followUpJobs,
    ownRequestJobs,
    domainEvents,
    logger: app.log,
  });
  // Activity's one read of background jobs (#1819), and the failed jobs Findings lists (#3309).
  const activity = new ActivityService({ now: now,
    finishedJobsKeptDays: tuning.kept.operatorRowsDays,
    windowLengths: tuning.activityWindow,
    jobs: ports.backgroundJobs,
    backgroundJobTypeDefinitions: ports.backgroundJobTypeDefinitions,
    syncRuns: ports.providerSyncRuns,
    sportEvents: owners.events.sportEvents,
    sportLeagues: owners.sportCatalog.sportLeagues,
  });
  // The Findings list and its one count over sync findings, failed jobs (#3309) and failed emails (#4595).
  const findings = new FindingsService({ syncFindings, failedJobs: activity, failedEmails: ports.emailMessages });
  // Each event slot's tiebreaker game (#2048): the rule's job and the Slots tab both write through it.
  // Voids the picks on games postponed or moved away (#2016): the void job's handler.
  const entryReceipts = createEntryReceipts(ports, { email, appBaseUrl, logger: app.log });
  // The one prediction service (#716): the pick routes, the preview and the void job's handler.
  const predictionService = buildPredictionService(ports, {
    now,
    entryDetails: contestService,
    receipts: entryReceipts,
    domainEvents,
    logger: app.log,
  });
  // The one raiser of result changes (#3113), the derivations' results step, held by the slot
  // tiebreakers and the player scores too, which the derivations are built from or beside.
  const eventResults = new EventResults({ domainEvents, sportEvents: owners.events.sportEvents });
  const gamePickVoids = predictionService;
  const seasonSlotDates = new SeasonSlotDatesService({
    seasons: owners.sportCatalog.sportLeagueSeasons,
    slotPlays: ports.slotPlays,
    slotPlayWriter: ports.slotPlayWriter,
    bracketSeats: ports.bracketSeats,
    domainEvents,
    overrides: ports.adminOverrides,
    findings: syncFindings,
    now,
    logger: app.log,
  });
  // Lock times (#3077): when entries and picks on each slot and Game close.
  const lockTimes = buildLockTimeService(ports, { domainEvents, toldOfLockMove: contestNotices, logger: app.log, now });
  const slotTiebreakers = new SlotTiebreakerService({
    years: ports.championshipYears,
    now: now,
    slots: createSlotTiebreakerReader(ports),
    games: ports.slotTiebreakers,
    eventRows: owners.events.sportEvents,
    findings: syncFindings,
    domainEvents,
    eventResults,
    logger: app.log,
  });
  // A Provider that keeps rate limiting raises a finding on each league it syncs (#2038).
  const providerRateLimits = new ProviderRateLimitWatch({
    now: now,
    findings: syncFindings,
    providers: ports.providerSettings,
    syncedLeagues: () => ports.sportLeagueSyncs.findEventSynced(),
    recheckMs: tuning.checkEvery.fastMs,
    // A provider call's ending is in no request or job: each write opens a unit of its own (#3683).
    unitOfWork: jobUnitOfWork,
    logger: app.log,
  });
  // A league's championship standings (#863): settlement, the championship routes and the year close read them here.
  const championshipService = buildChampionshipService(ports, {
    logger: app.log,
  });
  const championshipCalendarService = new ChampionshipCalendarService({ now: now, closedYears: ports.closedYears, contestYears: ports.contestYears, seasons: ports.championshipSeasons, settleSeasons: ports.settleSeasons, memberships: ports.leagueMemberships, logger: app.log });
  const boxScoreWait = finalBoxScoreWaitTuning(tuning);
  const contestSettlement = createContestSettlementService(ports, app.log, { domainEvents, jobs: scheduleJobs(JobSchedule.FINAL_BOX_SCORE_WAIT), findings: syncFindings, boxScoreWait, championship: championshipService });
  const eventLifecycleService = createEventLifecycleService(ports, {
    now: now,
    domainEvents,
    logger: app.log,
    contestSettlement,
    jobs: followUpJobs,
    findings: syncFindings,
    goLiveJobs: followUpJobs,
    goLiveRecheckMs: tuning.checkEvery.fastMs,
  });
  // Season competition and phase status, and the champion (#2158): the slots' status bubbles on up.
  const seasonCompetitionStatuses = buildSeasonCompetitionStatusService(ports, {
    findings: syncFindings,
    logger: app.log,
  });
  // Status bubbles up from Matches to slots to the event (#2013) and its competitions.
  const slotStatuses = buildSlotStatusService(ports, {
    now,
    eventLifecycle: eventLifecycleService,
    domainEvents,
    findings: syncFindings,
    competitions: seasonCompetitionStatuses,
    unitOfWork: jobUnitOfWork,
    logger: app.log,
  });
  // An event's derived statuses, written in the unit of work of the write they follow (#3111).
  const eventDerivations = new EventDerivations({
    dates: seasonSlotDates,
    locks: lockTimes,
    tiebreakers: slotTiebreakers,
    slotStatuses,
    competitions: seasonCompetitionStatuses,
    results: eventResults,
    schedule: owners.events.sportEvents,
    eventRows: owners.events.sportEvents,
    unitOfWork: jobUnitOfWork,
  });
  // A root admin's slot status move by hand (#2013), derived through the same derivation (#3389).
  const adminSlotStatuses = buildAdminSlotStatusService(ports, {
    now,
    domainEvents,
    derivations: eventDerivations,
    competitions: seasonCompetitionStatuses,
    logger: app.log,
  });
  // The one writer of players' composite Game scores (#2027): a box score write calls it in its
  // unit of work (#3118), and a rating run's SCORE_GAME_PLAYERS job calls it.
  const gamePlayerScores = new GamePlayerScoreService({ now: now,
    scores: owners.playerScores.gamePlayerScores,
    stats: owners.events.gamePlayerStats,
    contests: owners.contests.playerPickContests,
    profiles: owners.profiles.platformScoringProfiles,
    eventRows: owners.events.sportEvents,
    eventResults,
  });
  // A root admin's Re-settle of a slot (18.B): its route and its two jobs, through the one settlement.
  const slotResettles = buildSlotResettleService(ports, {
    recheckMs: tuning.checkEvery.regularMs,
    now,
    settlement: contestSettlement,
    findings: syncFindings,
    domainEvents,
    jobs: followUpJobs,
    ownRequestJobs,
    notices: createSlotResettleNotices(ports, { email, appBaseUrl,
    logger: app.log }),
    logger: app.log,
  });
  // A league's championship year closes once nothing in it is unfinished (#2021), on the close jobs' handlers.
  const championshipYears = new ChampionshipYearCloseService({ now: now, years: ports.leagueChampionshipYears, contestYears: ports.contestYears, cups: ports.cups, contests: ports.trophyContests, squads: ports.squads, leagues: ports.leagues, pointsProfiles: ports.pointsProfiles, championshipProfiles: ports.championshipProfiles, cupContests: ports.cupContests, domainEvents, logger: app.log });
  // The one cup service (#841): the cups routes, contest creation, a league's history and the crowning job all read cups through it.
  const cupService = buildCupService(ports, { now, liveContests: contestService, logger: app.log });
  // A league's past (#837), for its routes and the year's review.
  const historyService = buildHistoryService(ports, { championship: championshipService, cups: cupService, now, logger: app.log });
  // A closed year's review goes out by itself (#2666), on its own job.
  const yearReviews = new YearReviewService({
    history: historyService,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    appBaseUrl,
    email,
    planEntitlements,
    logger: app.log,
  });
  // The public event pages (#1007), for their routes and the commissioner notices that link to them.
  const eventPageService = createEventPageService({
    now: now,
    pages: ports.eventPageReader,
    sportEvents: owners.events.sportEvents,
    openingReader: () => createContestOpeningReader(ports),
    clutchCardOffering: ports.clutchCardOfferings,
    pollSizes: leaguePollSizes,
    contestTypeDefinitions: ports.contestTypeDefinitions,
    scoringProfiles: ports.platformScoringProfiles,
    logger: app.log,
  });
  // Cups crown on their own (#2036), and a correction to a crowned cup's contest is a finding.
  const cupCrowning = new CupCrowningService({
    now: now,
    cups: ports.cups,
    standings: cupService,
    findings: syncFindings,
    jobs: followUpJobs,
    logger: app.log,
  });
  // Admin saves, and the clear job of a change an event page shows (#3884), clear the public reads CloudFront keeps (#1181).
  const { cdn } = edges;
  // One set of event services for the admin routes, the synced event creation sweep and the draft event notices.
  const sportEventServices = createSportEventServices(ports, app.log.child({ module: 'events.service' }), tiers, eventLifecycleService, domainEvents, syncFindings, () => appSettings.get(EMAIL_SETTINGS), providers, seasonSchedule, (input) => writePlayerFieldRows(ports, input, domainEvents), eventDerivations, testDataAllowed, { scores: gamePlayerScores, unitOfWork: jobUnitOfWork }, slotResettles, routeUnitOfWork, lockTimes);
  const memberJoined = createMemberJoinedNotices(ports, { email, appBaseUrl, logger: app.log });
  const ingestionPersistence = new IngestionPersistence(ports, domainEvents, now, app.log, syncFindings);
  const eventDetailWrite = new EventDetailWrite({ unitOfWork: jobUnitOfWork, eventRows: owners.events.sportEvents, years: ports.championshipYears, persistence: ingestionPersistence, providerGames: sportEventServices.providerGames });
  const { jobLock } = edges;
  const eventLifecycleScheduler = new EventLifecycleScheduler({
    now: now,
    unitOfWork: jobUnitOfWork,
    sportEvents: owners.events.sportEvents,
    jobs: scheduleJobs(JobSchedule.EVENT_LIFECYCLE),
    jobLock,
    sweeps,
    intervalMs: tuning.checkEvery.regularMs,
    logger: app.log,
  });
  // A squares board nobody has drawn draws its numbers five minutes before kickoff (#1760), in a job of its own (#1773).
  // The one squares service (#1760): the board routes and the automatic draw.
  const squaresService = buildSquaresService(ports, {
    now,
    receipts: entryReceipts,
    logger: app.log,
  });
  const squaresAutoDraws = squaresService;
  const squaresAutoDrawScheduler = new SquaresAutoDrawScheduler({
    now: now,
    unitOfWork: jobUnitOfWork,
    squares: ports.squares,
    jobs: scheduleJobs(JobSchedule.SQUARES_AUTO_DRAW),
    jobLock,
    sweeps,
    intervalMs: tuning.checkEvery.fastMs,
    logger: app.log,
  });
  // A Sweepstakes nobody has drawn is dealt at its lock, or as soon after as it can be (#2700, #3107), in a job of its own.
  // The one selection service (#324): the selection room, the preview, the automatic draw and its receipts.
  // The one pick-write path (plans/117 §7.1), shared by the room and a pick change.
  const pickWrites = buildContestEntryPickService(ports, app.log);
  const selectionService = buildSelectionService(ports, {
    now,
    pickWrites,
    tiers,
    entryReceipts: contestService,
    entryDetails: contestService,
    domainEvents,
    logger: app.log,
  });
  // Saving one pick (#3973): its own service, reading one entry and the event's pick sheet.
  const entryPickChangeService = buildEntryPickChangeService(ports, {
    now,
    pickWrites,
    tiers,
    domainEvents,
    logger: app.log,
  });
  const sweepstakesAutoDraws = selectionService;
  const sweepstakesAutoDrawScheduler = new SweepstakesAutoDrawScheduler({
    now: now,
    unitOfWork: jobUnitOfWork,
    contests: ports.contests,
    jobs: scheduleJobs(JobSchedule.SWEEPSTAKES_AUTO_DRAW),
    jobLock,
    sweeps,
    intervalMs: tuning.checkEvery.fastMs,
    logger: app.log,
  });
  // The emails that come due on the clock (#845), each kind on a timer and lock of its own so a
  // slow one never holds up another or the lifecycle sweep, their ticks spread over the interval.
  // Each kind is two parts built apart (#3415): a sweep, given only its due reads and the job
  // starter, that finds what is due and queues a job for each; and the job's handler, given the
  // writers and the email sender, which goes only into the runner's table below.
  // Each contest's entry reminder check runs as its own job (#2848).
  const entryReminders = createEntryReminders(ports, { email, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, tiers, sends: ports.contestEntryReminderSends });
  // A commissioner's manual entry reminder (#4109): the contest page's offer and the send.
  const entryReminderSends = new EntryReminderSends({
    contests: ports.contests,
    sends: ports.contestEntryReminderSends,
    reminders: entryReminders,
    planEntitlements,
    readConfig: () => appSettings.get(EMAIL_SETTINGS),
    domainEvents,
    now,
    logger: app.log,
  });
  // Each league's Premium preview ending reminder is a job (#2852), and so is the move to Free (#3415).
  const planPreviewNotices = createPlanPreviewNotices(ports, { email, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, planEntitlements });
  // Each league's commissioner notices are a job (#2850).
  const offeringsReader = createNoticeOfferingsReader(ports);
  const commissionerNotices = createCommissionerNotices(ports, { email, jobs: scheduleJobs(JobSchedule.COMMISSIONER_NOTICES), readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, eventPages: eventPageService, offerings: offeringsReader, pageSize: tuning.size.workPage });
  // Live standings have no sweep: a results write queues its event's job, which queues each live contest's (#2849).
  const liveStandings = createLiveStandings(ports, { email, jobs: followUpJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), appBaseUrl, logger: app.log, planEntitlements, leaderboards: contestService });
  // Each draft event's warning runs as its own job (#2917).
  const draftEventNotices = createDraftEventNotices(ports, { email, appBaseUrl, logger: app.log, releaseReadiness: sportEventServices.sportEvents });
  const dueNotificationsSchedulers = dueNotificationsSchedulersOf([
    ...createDueNotificationSweeps(ports, { email, scheduleJobs, readConfig: () => appSettings.get(EMAIL_SETTINGS), offerings: offeringsReader, logger: app.log, pageSize: tuning.size.workPage }),
  ], { jobLock, sweeps, logger: app.log, unitOfWork: jobUnitOfWork, now: now, intervalMs: tuning.checkEvery.regularMs });
  // #1175: tables that grow without end are trimmed to their retention periods once a night.
  const nightlyCleanupScheduler = new NightlyCleanupScheduler({
    steps: [
      new RefreshTokenRetention(ports.refreshTokens, tuning.kept.operatorRowsDays, tuning.size.deleteBatch),
      emailRetention,
      new SyncRunDetailsRetention(ports.providerSyncRuns, tuning.kept.operatorRowsDays, tuning.size.deleteBatch),
      new SyncRunRetention(ports.providerSyncRuns, tuning.kept.syncRunMonths, tuning.size.deleteBatch),
      new ProviderDocumentRetention(ports.providerDocuments, tuning.kept.operatorRowsDays, tuning.size.deleteBatch),
      new SyncFindingRetention(ports.providerSyncFindings, tuning.kept.resolvedFindingsDays, tuning.size.deleteBatch),
      new AbandonedDraftRetention(ports.contests, tuning.size.deleteBatch, app.log),
      new BackgroundJobRetention(ports.backgroundJobs, ports.backgroundJobTypeDefinitions, tuning.kept.operatorRowsDays, tuning.size.deleteBatch),
      new CurrentSeasonRecompute(owners.sportCatalog.sportLeagueSeasons, app.log),
    ],
    tickMs: tuning.checkEvery.housekeepingMs,
    jobLock,
    logger: app.log,
    now: now,
  });
  const ingestionConfigService = new IngestionConfigService(appSettings, app.log);
  const platformSettingsService = new PlatformSettingsService({
    settings: appSettings,
    runtimeConfigs: ports.platformRuntimeConfig,
    users: ports.users,
    domainEvents,
    logger: app.log,
  });

  // The account, league, team and invitation services their routes receive (#3004), each built once.
  // The league and team services still take the client for their own Prisma calls, which #3004's
  // B4 moves behind ports.
  const { authService, passwordResetService, emailChangeUndoService, userService } = buildAccountServices(ports, { now, undoNow: now, email, appBaseUrl, jwtSecret: credentials.jwtSecret, tuning, logger: app.log });
  const paymentHistoryService = new PaymentHistoryService({ paymentKinds: ports.leaguePaymentKindDefinitions, payments: ports.leaguePayments, contests: ports.contests, users: ports.users, leagues: ports.leagues, logger: app.log });
  const leagueService = new LeagueService({ now: now, membershipCache: leagueMembershipCache,
    leagues: ports.leagues,
    memberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    pointsProfiles: ports.pointsProfiles,
    championshipProfiles: ports.championshipProfiles,
    leagueDelete: buildLeagueDelete(ports),
    logger: app.log,
  });
  const invitationService = new InvitationService({ now: now,
    invitations: ports.leagueInvitations,
    memberships: ports.leagueMemberships,
    leagues: ports.leagues,
    squads: ports.squads,
    users: ports.users,
    contests: ports.contests,
    domainEvents,
    squadMemberships: ports.squadMemberships,
    logger: app.log,
    email,
    appBaseUrl,
  });
  const memberService = new MemberService({
    leagueMemberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    squadOwnerInvitations: ports.squadOwnerInvitations,
    logger: app.log,
  });
  const memberDirectoryService = new MemberDirectoryService(ports.leagueMemberships, ports.users);
  const leaguePlanService = new LeaguePlanService({ now: now, leagues: ports.leagues, planEntitlements, logger: app.log });
  const leagueSettingsService = new LeagueSettingsService({ emailTemplateDefinitions: ports.emailTemplateDefinitions, leagues: ports.leagues, memberships: ports.leagueMemberships, favorites: ports.leagueFavoriteSportLeagues, sportLeagues: ports.sportLeagues });
  const leagueEventEmailSettingsService = new LeagueEventEmailSettingsService({
    leagues: ports.leagues,
    favorites: ports.leagueFavoriteSportLeagues,
    sportLeagues: owners.sportCatalog.sportLeagues,
    planEntitlements,
    logger: app.log,
  });
  const leagueFeatureSwitchService = new LeagueFeatureSwitchService({ now: now,
    leagues: ports.leagues,
    switches: ports.leagueFeatureSwitches,
    logger: app.log,
  });
  const leagueChampionshipSettingsService = new LeagueChampionshipSettingsService({ switches: leagueFeatureSwitchService, leagues: leagueService, planEntitlements });
  const leagueSetupGuideService = new LeagueSetupGuideService({ now: now,
    guides: ports.leagueSetupGuides,
    contests: ports.contests,
    logger: app.log,
  });
  const squadService = new SquadService({ now: now,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    leagueMemberships: ports.leagueMemberships,
    users: ports.users,
    standings: ports.contestEntryStandings,
    closedYears: ports.leagueChampionshipYears,
    cups: ports.cups,
    contestDeletes: ports.contestDeletes,
    squadOwnerInvitations: ports.squadOwnerInvitations,
    logger: app.log,
  });
  const squadOwnerInvitationService = new SquadOwnerInvitationService({ now: now,
    squadOwnerInvitations: ports.squadOwnerInvitations,
    leagueMemberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    leagues: ports.leagues,
    email,
    domainEvents,
    appBaseUrl,
  });
  const contestExpansionService = new ContestExpansionService({
    contests: ports.contests,
    leagues: ports.leagues,
    expansions: ports.contestExpansions,
    entries: owners.contests.contestEntries,
    planEntitlements,
    entryWindow: contestService,
    readConfig: () => appSettings.get(BILLING_SETTINGS),
    expanded: createContestExpandedNotices(ports, { email, appBaseUrl, logger: app.log }),
    logger: app.log,
  });

  // =========================================================================
  // Core plugins
  // =========================================================================
  // First, so every hook after it (the guard's refusals, the query budget) and every handler and
  // the error handler log on the request's context logger, which has no fallback (#3313).
  app.register(requestLoggingContext);
  app.register(requestReadMemo);
  app.register(requestJobStart, { starts: edges.jobStarts });
  app.register(requestQueryUsage);
  app.register(swaggerPlugin);
  // Before every route, so each write route's handler runs in one unit of work (#3005).
  logUnitOfWorkFailuresTo(app.log);
  app.register(unitOfWorkRoutes, { unitOfWork: routeUnitOfWork, actors: ports.users });
  // Before every route, so each id in a route path is a UUID checked before the route runs (#2863).
  app.register(idPathParametersPlugin);
  // The shared DTO components, once on the root: each route module's own registration then adds
  // nothing, so modules share one copy and one set of schema compilers (#2555).
  app.register(schemaComponentsPlugin);
  // Before every route, so it documents each one's session as it is declared (#2818).
  app.register(authGuard, { jwtSecret: credentials.jwtSecret });
  // Right after the guard and before every route, so every route gets its role's limit (#3227).
  app.register(requestLimitPlugin, { requestLimits: tuning.requestLimits });
  app.register(healthPlugin);
  // Reads this build's version-info.json: a build without one refuses to start.
  const versionService = new VersionService(readVersionInfo(), environment, process.version);
  app.register(versionModule, { prefix: '/version', operationId: 'getRootVersion', versionService });
  app.register(etagPlugin, { now: now, publicLifetimes: tuning.cache.public });
  answerErrorsWith(app, apiErrorDefinitions);

  // =========================================================================
  // Auth (public routes — no JWT required)
  // =========================================================================
  // One sign-in and sign-up limit for every route that signs in or creates an account (#2404).
  const { signInRateLimit } = edges;
  // One set of session cookies, for every route that starts, renews or ends a session.
  const sessionCookies = createSessionCookies(environment);
  app.register(authModule, { prefix: '/api/v1/auth', authService, passwordResetService, emailChangeUndoService, signInRateLimit, sessionCookies });
  app.register(usersModule, { prefix: '/api/v1/users', userService, authService, paymentHistoryService, emailPreferences, sessionCookies });
  app.register(versionModule, { prefix: '/api/v1/version', operationId: 'getVersion', versionService });

  const ingestionCallbacks: IngestionCallbacks = {
    async onEventDetail(detail: SportEventDetail, scope) {
      app.log.info({
        providerCode: detail.providerCode,
        eventExternalId: detail.externalId,
        sport: detail.sport,
        name: detail.name,
        startDate: detail.startDate.toISOString(),
        participantCount: detail.participants.length,
      }, 'Ingested event detail');
      // The field and its games in one unit of work (#3061); its tiers and prices follow in a job written with it (#1952).
      const persisted = await eventDetailWrite.write(detail, scope);
      app.log.info({ persisted: persisted.value }, 'Persisted event detail');
      return persisted;
    },
    async onLiveScores(result: ProviderLiveScores, { providerCode, providerRowId, sportEventId }) {
      app.log.info({
        category: result.category,
        providerCode,
        sportEventId,
      }, 'Ingested live scores (typed LiveScoreResult)');
      return publishLiveScoreUpdate(result, { sportEventId }, {
        now: now,
        ports,
        years: ports.championshipYears,
        providerCode,
        providerRowId,
        domainEvents,
        findings: syncFindings,
        logger: app.log,
        scoringFamilyForEvent,
        derivations: eventDerivations,
      });
    },
  };

  const providerSyncRunLedger = buildProviderSyncRunLedger(ports, { now, logger: app.log, findings: syncFindings });
  // A synced draft event is released on its own once its ready checks pass, in its league's window (#1823).
  const sportEventAutoReleaseScheduler = new SportEventAutoReleaseScheduler({
    now: now,
    unitOfWork: jobUnitOfWork,
    sportEvents: owners.events.sportEvents,
    jobs: scheduleJobs(JobSchedule.SPORT_EVENT_AUTO_RELEASE),
    jobLock,
    sweeps,
    intervalMs: tuning.checkEvery.housekeepingMs,
    logger: app.log,
  });
  // Each championship year settles once past its settle date (#2666): the hourly check queues one
  // check job per due year (#2922), which queues each league's year end and then settles the year.
  const championshipYearSettleScheduler = new ChampionshipYearSettleScheduler({
    now: now,
    unitOfWork: jobUnitOfWork,
    years: ports.championshipYears,
    settleSeasons: ports.settleSeasons,
    jobs: scheduleJobs(JobSchedule.CHAMPIONSHIP_YEAR_CHECK),
    jobLock,
    sweeps,
    intervalMs: tuning.checkEvery.housekeepingMs,
    logger: app.log,
  });
  const championshipYearCheck = new ChampionshipYearCheck({
    now: now,
    years: ports.championshipYears,
    settleSeasons: ports.settleSeasons,
    contestYears: ports.contestYears,
    jobs: followUpJobs,
    findings: syncFindings,
    logger: app.log.child({ module: 'championship.yearCheck' }),
  });
  // A field sync's tiers and prices, in the job it writes with the field (#1822, #1952, #3061).
  const syncedFieldValuation = new SyncedFieldValuationService({
    sportEvents: owners.events.sportEvents,
    tiers: sportEventServices.tiers,
    findings: syncFindings,
  });
  // Player ratings (#2028): the events sync asks them which weeks a short window still needs (#2030).
  const playerRatings = new PlayerRatingService({ now: now,
    facts: ports.ratingFacts,
    ratings: ports.playerRatings,
    domainEvents,
    findings: syncFindings,
    logger: app.log,
  });
  // The one owner of whether a Season's schedule is complete (#2644): its admin entry, its override's actions and the events sync's feed write through it.
  const seasonScheduleStates = new SeasonScheduleStateService({
    years: ports.championshipYears,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    cups: ports.cups,
    overrides: ports.adminOverrides,
    entries: new AdminOverrideEntries({ overrides: ports.adminOverrides, years: ports.championshipYears }),
    unitOfWork: jobUnitOfWork,
    domainEvents,
    now,
    logger: app.log,
  });
  // A sport league's events sync (#1819): the schedule and an admin's Sync now queue the same job.
  const leagueEventsSync = new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: ports.championshipYears,
    now: now,
    sportLeagues: ports.sportLeagueSyncs,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    seasonSchedule,
    seasonScheduleStates,
    firstGames: new SeasonFirstGameRead({ now: now, years: ports.championshipYears, seasons: owners.sportCatalog.sportLeagueSeasons, schedule: seasonSchedule, findings: syncFindings, logger: app.log }),
    ratingWindow: playerRatings,
    slotStatuses,
    seasonTeams: ingestionPersistence,
    seasonRows: owners.sportCatalog.sportLeagueSeasons,
    sportEvents: sportEventServices.sportEvents,
    findings: syncFindings,
    runMarks: new FetchingJobRunMarks(providerSyncRunLedger, jobUnitOfWork),
    runLedger: providerSyncRunLedger,
    weekPolls: new WeekPollSync({
      slots: ports.syncSlots,
      pollSizes: leaguePollSizes,
      polls: owners.events.weekPolls,
      schedule: seasonSchedule,
      mappings: owners.participants.participantProviderMappings,
      writer: owners.events.weekPollWriter,
      overrides: ports.adminOverrides,
      findings: syncFindings,
      derivations: eventDerivations,
      now,
    }),
    jobs: followUpJobs,
    syncNowJobs: ownRequestJobs,
    logger: app.log,
  });
  // Each synced league's roster for its current Season (#2025), queued by the sync tick.
  // The started and failed marks of a run whose job fetches, then writes (#3005).
  const fetchingJobRunMarks = new FetchingJobRunMarks(providerSyncRunLedger, jobUnitOfWork);
  const leagueRosterSync = new LeagueRosterSync({
    errorDefinitions: apiErrorDefinitions,
    years: ports.championshipYears,
    now: now,
    sportLeagues: ports.sportLeagueSyncs,
    seasons: owners.sportCatalog.sportLeagueSeasons,
    rosterSource: seasonSchedule,
    rosters: owners.participants.sportLeagueRosters,
    seasonTeams: owners.sportCatalog.bracketSeats,
    positionCodes: owners.ingestion.providerDefinitionMappings,
    participants: owners.participants.participants,
    adminOverrides: ports.adminOverrides,
    findings: syncFindings,
    runMarks: fetchingJobRunMarks,
    runLedger: providerSyncRunLedger,
    domainEvents,
    logger: app.log,
  });
  // A league's box score read for some of its Games: the BOX_SCORES sync's and the rating backfill's (#2026, #2029).
  const gameBoxScoreSync = new GameBoxScoreSync({
    years: ports.championshipYears,
    now: now,
    sportLeagues: ports.sportLeagueSyncs,
    sportEvents: owners.events.sportEvents,
    boxScoreSource: seasonSchedule,
    stats: ports.gamePlayerStats,
    mappings: ports.participantProviderMappings,
    playerPickContests: ports.playerPickContests,
    eventRows: owners.events.sportEvents,
    findings: syncFindings,
    overrides: ports.adminOverrides,
    scores: gamePlayerScores,
    unitOfWork: jobUnitOfWork,
  });
  // An event's box scores for the Games a contest picking players covers (#2026), queued by the sync tick.
  const eventBoxScoreSync = new EventBoxScoreSync({
    sportLeagues: ports.sportLeagueSyncs,
    boxScores: gameBoxScoreSync,
    runMarks: fetchingJobRunMarks,
    runLedger: providerSyncRunLedger,
  });
  // The one scheduler of provider syncs (#2009): each minute it queues the due syncs as jobs.
  const syncTick = new SyncTick({
    recheckMs: tuning.checkEvery.fastMs,
    now: now,
    unitOfWork: jobUnitOfWork,
    sportLeagues: ports.sportLeagueSyncs,
    dueWork: ports.syncDueWork,
    jobHistory: ports.backgroundJobs,
    jobs: scheduleJobs(JobSchedule.SYNC_TICK),
    registry,
    schedule: ingestionConfigService,
    notifiedProviderCadence: () => notifiedProviderCadenceOf(providerWebhooks),
    jobLock,
    sweeps,
    logger: app.log,
  });
  // Each provider's clock-driven sync findings, one job per provider the tick queues (#2921).
  const providerFindingsCheck = new ProviderFindingsCheck({
    now: now,
    sportLeagues: ports.sportLeagueSyncs,
    dueWork: ports.syncDueWork,
    registry,
    schedule: ingestionConfigService,
    documents: ports.providerDocuments,
    failedJobs: ports.backgroundJobs,
    findings: syncFindings,
    kindDefinitions: owners.ingestion.syncFindingKindDefinitions,
  });
  // An event's field and scores syncs, whoever queued them: the tick, a webhook or Sync now.
  const eventSyncJobs = buildEventSyncJobs(ports, {
    now,
    feeds: new EventFeedSync(registry, ingestionCallbacks, now, app.log),
    syncRunLedger: providerSyncRunLedger,
    runMarks: fetchingJobRunMarks,
    registry,
    schedule: ingestionConfigService,
    logger: app.log,
  });
  const ingestionService = new IngestionService({
    years: ports.championshipYears,
    now: now,
    registry,
    sportEvents: owners.events.sportEvents,
    syncRuns: ports.providerSyncRuns,
    sportLeagues: ports.sportLeagueSyncs,
    providerSettings: ports.providerSettings,
    webhooks: providerWebhooks,
    jobHistory: ports.backgroundJobs,
    syncRunLedger: providerSyncRunLedger,
    // Its one job is a root admin's Sync now of an event.
    syncNowJobs: ownRequestJobs,
    logger: app.log,
  });
  // The task that runs the background work runs the job runner (#1186); a job it queues itself wakes
  // it, and one an API-only task queued is found by its poll.
  // A league's player tier sets, built as each slot falls due (#2030).
  const playerTierSets = createPlayerTierSetService(ports, { jobs: scheduleJobs(JobSchedule.FINAL_BOX_SCORE_WAIT), findings: syncFindings, boxScoreWait, domainEvents }, app.log);
  // The box scores a league's rating windows are missing (#2029), queued by a rating run that finds them.
  const ratingBoxScoreBackfill = new RatingBoxScoreBackfill({ now: now,
    recheckMs: tuning.checkEvery.fastMs,
    sportLeagues: ports.sportLeagueSyncs,
    ratings: playerRatings,
    dueWork: ports.syncDueWork,
    schedule: ingestionConfigService,
    jobHistory: ports.backgroundJobs,
    boxScores: gameBoxScoreSync,
    jobs: followUpJobs,
    logger: app.log,
  });
  // A league's identity rows at a provider naming our keys (#3282): the root admin's action, and a re-map onto such a provider (#3288).
  const providerIdentityMappings = new ProviderIdentityMappingService({
    mappings: ports.providerDefinitionMappings,
    sportLeagues: ports.sportLeagueSyncs,
    seasons: ports.sportLeagueSeasons,
    sportEvents: ports.sportEvents,
    games: ports.sportEventRoundMatchGames,
    participants: ports.participantProviderMappings,
    findings: syncFindings,
    kindDefinitions: owners.ingestion.syncFindingKindDefinitions,
    logger: app.log,
  });
  // A provider switch's re-map (#2032), queued by a root admin before the switch.
  const providerRemap = new ProviderRemapService({
    identity: providerIdentityMappings,
    providerLeagues: sportEventServices.sportLeagues,
    eventRows: owners.events.sportEvents,
    now: now,
    remap: ports.providerRemap,
    participants: owners.participants.participants,
    sportLeagues: ports.sportLeagueSyncs,
    schedule: seasonSchedule,
    findings: syncFindings,
    // A re-map is only ever a root admin's own request.
    ownRequestJobs,
    logger: app.log,
  });
  // Every job type's handler (#3004): the caller builds the runner that runs them.
  const jobHandlers: BackgroundJobHandlers = {
    SYNC_EVENT_FIELD: { fetch: (payload, context) => eventSyncJobs.fetchField(payload, context) },
    SYNC_EVENT_SCORES: { fetch: (payload, context) => eventSyncJobs.fetchScores(payload, context) },
    CONTEST_STARTED_EMAILS: (payload) => contestEmailJobs.contestStarted(payload),
    CONTEST_SETTLED_EMAILS: (payload) => contestEmailJobs.contestSettled(payload),
    CONTEST_EVENT_CHANGED_EMAILS: (payload, context) => contestEmailJobs.contestEventChanged(payload, context),
    CONTEST_RESULTS_CORRECTED_EMAILS: (payload) => contestEmailJobs.contestResultsCorrected(payload),
    SETTLE_SLOT_CONTESTS: {
      list: (payload) => eventLifecycleService.listSlotContestsToSettle(payload),
      item: (payload, item, context) => eventLifecycleService.settleSlotContest(payload, item, context),
    },
    RESETTLE_SLOT_CONTESTS: (payload) => slotResettles.resettleSlotContests(payload),
    RESETTLE_CONTEST: (payload, context) => slotResettles.resettleContest(payload, context),
    CLOSE_RESETTLED_SLOT_FINDINGS: (payload) => slotResettles.closeResettledSlotFindings(payload),
    SETTLE_GAME_CONTESTS: (payload) => eventLifecycleService.settleFinishedGameContests(payload),
    SETTLE_GAME_CONTEST: (payload) => eventLifecycleService.settleGameContest(payload),
    SYNC_LEAGUE_EVENTS: { parts: (payload, context) => leagueEventsSync.parts(payload, context) },
    RELEASE_SPORT_EVENT: releaseSportEventJobHandler(sportEventServices.sportEvents),
    VALUE_SYNCED_FIELD: (payload) => syncedFieldValuation.run(payload),
    ACTIVATE_EVENT_CONTESTS: (payload) => eventLifecycleService.activateEventContests(payload),
    RESOLVE_MAPPED_PARTICIPANT_FINDINGS: resolveMappedParticipantFindingsJobHandler(syncFindings),
    REFRESH_EVENT_DERIVATIONS: refreshEventDerivationsJobHandler(eventDerivations),
    RECHECK_REMINDERS: recheckRemindersJobHandler(ports.contests, now),
    VOID_UNPLAYED_GAME_PICKS: voidUnplayedGamePicksJobHandler(gamePickVoids),
    REOPEN_VOIDED_ENTRY_WEEKS: reopenVoidedEntryWeeksJobHandler(gamePickVoids),
    TELL_SETTLED_EVENT_START: (payload) => sportEventServices.sportEvents.tellSettledStart(payload.sportEventId),
    SYNC_LEAGUE_ROSTER: { fetch: (payload, context) => leagueRosterSync.fetch(payload, context) },
    SYNC_EVENT_BOX_SCORES: { fetch: (payload, context) => eventBoxScoreSync.fetch(payload, context) },
    CHECK_PROVIDER_FINDINGS: { parts: (payload) => providerFindingsCheck.parts(payload) },
    CLOSE_LEAGUE_CHAMPIONSHIP_YEAR: (payload) => championshipYears.closeJobYear(payload),
    CHECK_CHAMPIONSHIP_YEAR: (payload) => championshipYearCheck.checkJobYear(payload),
    YEAR_IN_REVIEW_EMAILS: (payload) => yearReviews.sendJobYear(payload),
    CROWN_DUE_CUPS: (payload) => cupCrowning.crownDueCups(payload),
    FLAG_CROWNED_CUP_CORRECTION: (payload) => cupCrowning.flagCrownedCupCorrection(payload),
    REMAP_PROVIDER: { parts: (payload) => providerRemap.parts(payload) },
    DRAW_SQUARES_BOARD: drawSquaresBoardJobHandler(squaresAutoDraws, app.log.child({ module: 'squares.autoDraw' })),
    CONTEST_ENTRY_REMINDERS: contestEntryRemindersJobHandler(entryReminders, now),
    SEND_CONTEST_ENTRY_REMINDER: sendContestEntryReminderJobHandler(entryReminders, now),
    SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler(selectionService),
    LEAGUE_PLAN_PREVIEW_ENDING_EMAILS: planPreviewEndingJobHandler(planPreviewNotices, now),
    MOVE_ENDED_PLANS_TO_FREE: moveEndedPlansToFreeJobHandler(leaguePlanService, now),
    // A change an event page shows clears the pages at the CDN, awaited, so a failed clear is tried again (#3884),
    // and again once every task's own copy has run out, as the job's next run (audit E1).
    CLEAR_EVENT_PAGES: clearEventPagesJobHandler(cdn, followUpJobs, now, cdnInvalidatorTuning(tuning).settleMs),
    RAISE_PARTICIPANT_EVENT_VERSIONS: raiseParticipantEventVersionsJobHandler({ sportEvents: owners.events.sportEvents, eventRows: owners.events.sportEvents }),
    LEAGUE_MEMBER_JOINED_EMAILS: memberJoinedNextDayJobHandler(memberJoined),
    LEAGUE_MEMBER_JOINED_EMAIL: memberJoinedAtOnceJobHandler(memberJoined),
    LEAGUE_JOIN_SUCCESS_EMAIL: joinWelcomeJobHandler(invitationService),
    LEAGUE_COMMISSIONER_NOTICES: commissionerNoticesJobHandler(commissionerNotices, now),
    LEAGUE_COMMISSIONER_NOTICE: commissionerNoticeJobHandler(commissionerNotices, now),
    // A page decides what is due at its sweep's moment, carried in its payload, never at its own run (#2825).
    COMMISSIONER_NOTICES_PAGE: commissionerNoticesPageJobHandler(commissionerNotices),
    SPORT_EVENT_LIVE_STANDINGS: sportEventLiveStandingsJobHandler(liveStandings, now),
    CONTEST_LIVE_STANDINGS: contestLiveStandingsJobHandler(liveStandings, now),
    CONTEST_STANDINGS_MOMENT: contestStandingsMomentJobHandler(liveStandings, now),
    SPORT_EVENT_STILL_DRAFT_EMAILS: sportEventStillDraftEmailsJobHandler(draftEventNotices, now),
    DRAW_SWEEPSTAKES: drawSweepstakesJobHandler(sweepstakesAutoDraws, syncFindings, app.log.child({ module: 'sweepstakes.autoDraw' })),
    SCORE_GAME_PLAYERS: async (payload) => {
      const counts = await gamePlayerScores.scoreGames(payload);
      return { changedCount: counts.rowsWritten, result: { ...counts } };
    },
    RATE_LEAGUE_PLAYERS: async (payload) => {
      const result = await playerRatings.rateLeague(payload.sportLeagueId);
      return { changedCount: result.ratingsChanged, result: { ...result } };
    },
    BACKFILL_RATING_BOX_SCORES: { fetch: (payload, context) => ratingBoxScoreBackfill.fetch(payload, context) },
    BUILD_PLAYER_TIER_SETS: buildPlayerTierSetsJobHandler(playerTierSets),
  };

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
    leagueSettingsService,
    leagueEventEmailSettingsService,
    leagueChampionshipSettingsService,
    leagueSetupGuideService,
    leagues: ports.leagues,
    leagueMemberships: ports.leagueMemberships,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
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
    leagueMemberships: ports.leagueMemberships,
  });
  app.register(squadsModule, {
    prefix: '/api/v1/leagues/:id/squads',
    squadService,
    squadOwnerInvitationService,
    leagues: ports.leagues,
    leagueMemberships: ports.leagueMemberships,
    squads: ports.squads,
    squadMemberships: ports.squadMemberships,
    squadOwnerInvitations: ports.squadOwnerInvitations,
  });
  app.register(invitationsModule, { prefix: '/api/v1/invitations', invitationService, users: ports.users });
  app.register(teamInvitationsModule, { prefix: '/api/v1/team-invitations', squadOwnerInvitationService, authService, signInRateLimit, sessionCookies });
  // The public reads each API task keeps for a TTL (#1181): built here and handed in, as a route file builds nothing (#3244).
  const publicReadTtlMs = tuning.cache.liveMs;
  // Every write here is refused in an inactive league (#2692): the service checks the contest it loads (`assertLeagueWritable`), at no extra query.
  const contestManagementService = createContestManagementService(ports, app.log, planEntitlements, {
    domainEvents,
    cups: cupService,
    tiers,
    contestOpened: contestNotices,
    // Create contest's event list is the same for every office league (#3960): kept per sport league like the public lists.
    eventLists: new ReadCache<KeptRead<ContestEventList>>(publicReadTtlMs),
  });
  app.register(contestsModule, {
    prefix: '/api/v1/leagues/:id/contests',
    entryReminderSends,
    planEntitlements,
    contestService,
    contestManagementService,
    leagues: ports.leagues,
    leagueMemberships: ports.leagueMemberships,
  });
  app.register(contestManagementModule, {
    prefix: '/api/v1/leagues/:id/contest-management',
    contestManagementService,
    entryReminderSends,
    createContestMenu: new CreateContestMenuReader({
      sports: owners.sportCatalog.sports,
      sportLeagues: owners.sportCatalog.sportLeagues,
      favorites: ports.leagueFavoriteSportLeagues,
      openYears: contestManagementService,
    }),
    leagueMemberships: ports.leagueMemberships,
  });
  app.register(contestsByIdModule, {
    prefix: '/api/v1/contests',
    contestService,
    entryReminderSends,
    entryStandings: createContestEntryStandingService(ports, app.log, { boards: contestService, tiers }),
    contests: ports.contests,
    leagues: ports.leagues,
    leagueMemberships: ports.leagueMemberships,
  });
  // A closed championship year needs PAST_YEARS on the routes that read one (#2021).
  app.register(cupsModule, { prefix: '/api/v1/leagues/:id/cups', planEntitlements, closedYears: ports.leagueChampionshipYears, cupService, leagueMemberships: ports.leagueMemberships });
  app.register(championshipModule, {
    prefix: '/api/v1/leagues/:id/championship',
    planEntitlements,
    closedYears: ports.leagueChampionshipYears,
    championshipService,
    championshipCalendarService,
    leagueMemberships: ports.leagueMemberships,
  });
  app.register(historyModule, { prefix: '/api/v1/leagues/:id/history', planEntitlements, closedYears: ports.leagueChampionshipYears, historyService, leagueMemberships: ports.leagueMemberships });
  // The contest types pages' one grouping (#3977): its template module answers from it, and a sport
  // league save clears it, since it lists only switched-on leagues.
  const contestTypesCatalogCache = new ReadCache<ContestTypeCatalog>(publicReadTtlMs);
  app.register(contestConfigTemplatesModule, {
    prefix: '/api/v1/contest-config-templates',
    cdn,
    contestConfigTemplateReadCaches: { lists: new ReadCache<ContestConfigTemplateDto[]>(publicReadTtlMs), choices: new ReadCache<ContestConfigTemplateChoiceDto[]>(publicReadTtlMs), catalog: contestTypesCatalogCache },
    contestConfigTemplateService: new ContestConfigTemplateService(ports.contestSetups, ports.slotDefinitions, ports.clutchCardOfferings, leaguePollSizes, ports.contestTypeDefinitions, owners.sportCatalog.slotKindDefinitions, app.log),
  });
  // A sport league's public page (#1007): the events admin's overviews and the sport league routes.
  const sportLeaguePageService = buildSportLeaguePageService(ports, { now, webhooks: providerWebhooks, findings: syncFindings, logger: app.log });
  app.register(eventsModule, {
    prefix: '/api/v1/events',
    ingestionService,
    sportEventServices,
    sportLeaguePageService,
    seasonSlotGamesService: buildSeasonSlotGamesService(ports, {
      seasonSchedule,
      unitOfWork: routeUnitOfWork,
      findingViews: syncFindings,
      logger: app.log.child({ module: 'events.slot-games' }),
    }),
    unplacedGames: buildUnplacedGamesRead(ports, { registry, providerGames: sportEventServices.providerGames }),
    lockTimes,
    seasonSlotWindowService: buildSeasonSlotWindowService(ports, {
      domainEvents,
      derivations: eventDerivations,
      logger: app.log.child({ module: 'events.slot-window' }),
    }),
    slotTiebreakers,
    slotStatuses: adminSlotStatuses,
    slotResettles,
    jobs: followUpJobs,
  });
  app.register(contestTypeDefinitionsModule, { prefix: '/api/v1/contest-type-definitions', contestTypeDefinitionService: new ContestTypeDefinitionService(ports.contestTypeDefinitions) });
  app.register(sportsModule, { prefix: '/api/v1/sports', sports: owners.sportCatalog.sports, sportListCache: new ReadCache<SportListResponse>(publicReadTtlMs) });
  app.register(sportLeaguesModule, {
    prefix: '/api/v1/sport-leagues',
    cdn,
    sportLeagueListCache: new ReadCache<SportLeagueListResponse>(publicReadTtlMs),
    contestTypesCatalogCache,
    sportLeagueService: sportEventServices.sportLeagues,
    sportLeagueOverviewService: new SportLeagueOverviewService({ now: now, reader: ports.sportLeagueOverviews, findings }),
    sportLeaguePageService,
    sportLeagueSetupChecksService: new SportLeagueSetupChecksService({ sportLeagues: ports.sportLeagueSyncs, seasons: ports.sportLeaguePages, findings: ports.providerSyncFindings, kindDefinitions: owners.ingestion.syncFindingKindDefinitions, schedule: ingestionConfigService, now }),
    seasonAdminService: new SeasonAdminService({ now: now, providers: owners.ingestion.providerSettings, seasons: owners.sportCatalog.sportLeagueSeasons, domainEvents, logger: app.log }),
    seasonScheduleStateService: seasonScheduleStates,
    adminSlotStatusService: adminSlotStatuses,
    providerIdentityMappingService: providerIdentityMappings,
  });
  const profiles = createProfileServices(ports, app.log);
  app.register(platformTierProfilesModule, { prefix: '/api/v1/tier-profiles', platformTierProfiles: profiles.platformTierProfiles });
  app.register(pricingProfilesModule, { prefix: '/api/v1/pricing-profiles', pricingProfileDefinitionService: new PricingProfileDefinitionService(ports.pricingProfileDefinitions) });
  app.register(platformScoringProfilesModule, { prefix: '/api/v1/scoring-profiles', platformScoringProfiles: profiles.platformScoringProfiles });
  app.register(platformRatingProfilesModule, { prefix: '/api/v1/rating-profiles', platformRatingProfiles: profiles.platformRatingProfiles });
  app.register(platformLockProfilesModule, { prefix: '/api/v1/lock-profiles', platformLockProfiles: profiles.platformLockProfiles });
  app.register(platformPointsProfilesModule, { prefix: '/api/v1/points-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  app.register(championshipYearsAdminModule, { prefix: '/api/v1/championship-years', championshipYearsAdmin: new ChampionshipYearAdminService({ now: now, years: ports.championshipYears, settleSeasons: ports.settleSeasons, contestYears: ports.contestYears, leagues: ports.leagues }) });
  app.register(platformChampionshipProfilesModule, { prefix: '/api/v1/championship-profiles', platformChampionshipSettingsProfiles: profiles.platformChampionshipSettingsProfiles });
  app.register(eventPagesModule, { prefix: '/api/v1/event-pages', eventPageService, publicBrowserMs: tuning.cache.public.browserMs, eventPageReadCaches: { next: new ReadCache<KeptRead<EventPageView[]>>(publicReadTtlMs), lists: new ReadCache<KeptRead<EventPageView[]>>(publicReadTtlMs), pages: new ReadCache<KeptRead<EventPageReadView>>(publicReadTtlMs) } });
  app.register(participantsModule, { prefix: '/api/v1/participants', participantService });
  app.register(platformModule, { prefix: '/api/v1/platform', ingestionConfigService, platformSettingsService, cdn });
  app.register(emailTestModule, { prefix: '/api/v1/platform/email', emailTest });
  app.register(systemEmailModule, { prefix: '/api/v1/platform/emails', systemEmails });
  const providerDocumentScopes = buildProviderDocumentScopes(ports);
  app.register(ingestionModule, {
    documentBodyLimitBytes: tuning.bodyBytes.document,
    prefix: '/api/v1/ingestion',
    ingestionService,
    providerRegistry: registry,
    leagueEventsSync,
    providerRemap,
    jobs: followUpJobs,
    activity,
    providerSettings: buildProviderSettingsService(ports, { webhooks: providerWebhooks, allowsTestData: testDataAllowed, logger: app.log }),
    providerDocuments: buildProviderDocumentService(ports, { jobs: followUpJobs, findings: syncFindings, allowsTestData: testDataAllowed, now, logger: app.log }),
    newestProviderDocuments: new NewestProviderDocumentReader({ scopes: providerDocumentScopes, documents: ports.providerDocuments }),
    sampleProviderDocuments: new SampleProviderDocumentReader({ scopes: providerDocumentScopes }),
  });
  app.register(syncFindingsModule, { prefix: '/api/v1/ingestion/sync-findings', syncFindings, findings, jobs: followUpJobs });
  app.register(findingsModule, { prefix: '/api/v1/ingestion/findings', findings });
  app.register(adminOverridesModule, {
    prefix: '/api/v1/admin-overrides',
    adminOverrideActions: new AdminOverrideActions({
      overrides: ports.adminOverrides,
      places: ports.adminOverridePlaces,
      facts: storedFactAccesses(createAdminOverrideFactAccesses({ eventGames: createEventGamesReader(ports), gameResults: createGameResultsReader(ports), slots: owners.sportCatalog.slotStatuses, contests: ports.contests, games: ports.sportEventRoundMatchGames, bracket: sportEventServices.bracket, results: sportEventServices.matchResults, gameStatusOwners: sportEventServices.roundCallOffOwners, domainEvents, derivations: eventDerivations, fieldRows: owners.events.sportEventParticipants, field: sportEventServices.field, fieldGames: owners.events.fieldGames, strokePlay: sportEventServices.strokePlayResults, raceResults: sportEventServices.raceResults, seasonSlotStarts: sportEventServices.seasonSlotStarts, weekPollFills: sportEventServices.weekPollFills, polls: owners.events.weekPolls, rankedContests: ports.contests, now, seasons: owners.sportCatalog.sportLeagueSeasons, seasonSchedule: seasonScheduleStates, participants: owners.participants.participants, participantFacts: participantFactEntries, sportLeagues: ports.sportLeagueSyncs, valuations: owners.events.sportEventSlotParticipantValuations, tiering: sportEventServices.tiers, events: owners.events.sportEvents, eventFacts: sportEventServices.eventFacts, leagueEventsSync, jobs: followUpJobs, boxScoreStats: sportEventServices.boxScoreStatEntries, boxScores: ports.gamePlayerStats })),
      findings: syncFindings,
      offers: adminOverrideOffers,
      actionDefinitions: owners.ingestion.syncFindingActionDefinitions,
      sync: ingestionService,
      events: owners.events.sportEvents,
      resettles: slotResettles,
      now,
      logger: app.log.child({ module: 'admin-overrides.service' }),
    }),
  });
  app.register(upcomingStartsModule, { prefix: '/api/v1/ingestion/upcoming-starts', upcomingStarts: new UpcomingStartsService({ reader: ports.upcomingStarts, overrides: ports.adminOverrides, now: now }) });
  app.register(activityModule, { prefix: '/api/v1/activity', activity, jobs: followUpJobs });
  app.register(activityJobModule, { prefix: '/api/v1/activity/jobs', activity, jobs: followUpJobs });
  app.register(customersModule, {
    prefix: '/api/v1/customers',
    customers: new CustomerService({ now: now, planEntitlements, leagues: ports.leagues, memberships: ports.leagueMemberships, contests: ports.contests, users: ports.users, logger: app.log }),
  });
  app.register(clientLogsModule, { prefix: '/api/v1/client-logs', clientLogService: new ClientLogService({
    logger: app.log,
    now: now,
    ...clientLogTuning(tuning),
  }) });
  app.register(providerWebhooksModule, {
    bodyLimitBytes: tuning.bodyBytes.small,
    prefix: '/api/v1/provider-webhooks',
    now: now,
    notifications: new ProviderNotificationService({
      now: now,
      sportEvents: owners.events.sportEvents,
      games: ports.sportEventRoundMatchGames,
      sportLeagues: ports.sportLeagueSyncs,
      findings: syncFindings,
      jobs: followUpJobs,
      coalesceMs: tuning.feed.webhookBurstMs,
      reconcileDelayMs: tuning.feed.reconcileAfterMs,
      logger: app.log,
    }),
    webhooks: providerWebhooks,
    providers: ports.providerSettings,
    jobs: followUpJobs,
  });
  app.register(emailEventsModule, {
    prefix: '/api/v1/email',
    deliveryEvents,
    ...edges.emailEvents,
  });
  app.register(emailUnsubscribeModule, { prefix: '/api/v1/email', preferences: emailPreferences });

  // =========================================================================
  // Draft module
  // =========================================================================
  app.register(selectionsModule, {
    prefix: '/api/v1/selections',
    selectionService,
    entryPickChangeService,
    predictionService,
    squaresService,
    contests: ports.contests,
    leagues: ports.leagues,
    leagueMemberships: ports.leagueMemberships,
  });
  app.register(pickPreviewModule, { prefix: '/api/v1/leagues/:id/pick-preview', selectionService, predictionService, leagueMemberships: ports.leagueMemberships });


  return {
    appSettings,
    authService,
    providerWebhooks,
    providerRateLimits,
    syncFindings,
    jobUnitOfWork,
    backgroundJobs: followUpJobs,
    jobHandlers,
    providerSyncRunLedger,
    emailSender,
    sportLeagueSyncs: ports.sportLeagueSyncs,
    schedulers: {
      syncTick,
      eventLifecycleScheduler,
      squaresAutoDrawScheduler,
      sweepstakesAutoDrawScheduler,
      sportEventAutoReleaseScheduler,
      championshipYearSettleScheduler,
      dueNotificationsSchedulers,
      nightlyCleanupScheduler,
    },
  };
}

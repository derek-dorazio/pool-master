/**
 * Builds the notification emails (#845) from their Prisma adapters: the clock-driven ones' sweeps
 * (`createDueNotificationSweeps`, each on a `DueNotificationsScheduler`) apart from their job
 * handlers (#3415), and the contest milestone ones for the services that move a contest.
 */

import { systemClock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { JobSchedule } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailService } from '../email';
import type { JobRequests, ScheduleRunJobs } from '../background-jobs/background-job-queue';
import type { EventSetSlotReads } from '../events/event-set-slot-reader';
import { createEventFieldReader, createEventGamesReader } from '../events/wiring';
import { CommissionerNotices, type CommissionerNoticeDeps } from './commissioner-notices';
import { ContestExpandedNotices } from './contest-expanded-notices';
import { ContestEmailJobs, type ContestEmailJobDeps } from './contest-email-jobs';
import { ContestNotices, type ContestNoticeDeps } from './contest-notices';
import { DraftEventNotices, type DraftEventNoticeDeps } from './draft-event-notices';
import { EntryReceipts } from './entry-receipts';
import { EntryReminders, type EntryReminderDeps } from './entry-reminders';
import { LiveStandings, type LiveStandingsDeps } from './live-standings';
import { MemberJoinedNotices } from './member-joined-notices';
import { PlanPreviewNotices } from './plan-preview-notices';
import type { CommissionerNoticesDueDeps } from './commissioner-notices-due';
import { CommissionerNoticesSweep } from './commissioner-notices-sweep';
import { DraftEventNoticesSweep } from './draft-event-notices-sweep';
import { EntryRemindersSweep } from './entry-reminders-sweep';
import { MemberJoinedNoticesSweep } from './member-joined-notices-sweep';
import { PlanPreviewNoticesSweep } from './plan-preview-notices-sweep';
import { SlotResettleNotices } from './slot-resettle-notices';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { DueNotificationKind, type NamedDueNotifications } from './due-notifications-scheduler';
import type {
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestRepository,
  ContestSquaresRepository,
  EmailMessageRepository,
  LeagueFavoriteSportLeagueRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SlotTiebreakerRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportLeagueSeasonRepository,
  SquadMembershipRepository,
  StandingsEmailPositionRepository,
  UserRepository,
  ContestTypeDefinitionReader,
  ScoringFamilyDefinitionReader,
  EmailTemplateDefinitionReader,
} from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import type { GamePickReads } from '../contest-entry-picks/game-picks';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface NotificationPorts {
  /** What each contest type is (#4419). */
  readonly contestTypeDefinitions: ContestTypeDefinitionReader;
  /** What each scoring family is (#4420). */
  readonly scoringFamilyDefinitions: ScoringFamilyDefinitionReader;
  /** What each system email is: when it goes out and how much it shows (#4441). */
  readonly emailTemplateDefinitions: EmailTemplateDefinitionReader;
  readonly eventSetSlots: EventSetSlotReads;
  readonly contestConfigurations: Pick<ContestConfigurationRepository, 'findRosterRulesByContest' | 'findRulesByContest' | 'findRulesByContests' | 'findScoringDefinitionByContest' | 'findSummarySettingsByContest'>;
  readonly contestEntries: Pick<ContestEntryRepository, 'findEntrants' | 'findEntrantsOfSlot' | 'findToRemind' | 'findWithTiebreakerGuessOnSlot'>;
  readonly entriesWithSquads: EntryWithSquadReads;
  readonly contestEntryPicks: Pick<ContestEntryPickRepository, 'countByEntriesInEvent'>;
  readonly contestEntryRoundMatchPredictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent'>;
  readonly gamePicks: GamePickReads;
  readonly contestEntrySlotStandings: Pick<ContestEntrySlotStandingRepository, 'findByContest' | 'findSettledGameSlots' | 'findSettledSurvivorWeeks'>;
  readonly contestEntryStandings: Pick<ContestEntryStandingRepository, 'findByContest' | 'findWinnersByContests'>;
  readonly contests: Pick<ContestRepository, 'findBySportEvent' | 'findBySportEvents' | 'findCoveringEvent' | 'findDraftsLockingBy' | 'findLeagueCompletedOneEventContests' | 'findLeagueContestsOnSportEvents' | 'findLeagueDraftsLockingBy' | 'findLiveIdsOnEvent' | 'findReminderCheckDue' | 'findReminderCheckIdsDue' | 'findWithCoverageById' | 'findWithDrawById' | 'scheduleReminderCheck'>;
  readonly emailMessages: Pick<EmailMessageRepository, 'findLastToldLockOfContest' | 'findLastToldStartOfContest'>;
  readonly leagueFavoriteSportLeagues: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeagues'>;
  readonly leagueMemberships: Pick<LeagueMembershipRepository, 'lockLeague' | 'countActiveByLeagues' | 'findByLeagueAndUser' | 'findMembersJoinedBetween' | 'findLeagueMembersJoinedBetween' | 'countMemberJoinsBefore'>;
  readonly leagues: Pick<LeagueRepository, 'findById' | 'findByIds' | 'findPage' | 'findPlansEndingBetween' | 'findWithPlanEndingBetween' | 'hasEndedPlans'>;
  readonly slotTiebreakers: Pick<SlotTiebreakerRepository, 'findTiebreakerGame'>;
  readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findBracketTeams' | 'findFieldsForEvents' | 'findHighestStartedRound' | 'findPickedRows' | 'findPlayerFieldForEvent' | 'findRoundProgress' | 'findScoringFields' | 'findScoringPlayers'>;
  readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'countWeekGamesBySportEvents' | 'findGameLocks' | 'findGameTimes' | 'findMovedToSlots' | 'findNextSquaresLocks' | 'findPostponedOrMoved' | 'findRoundCompletedAt' | 'findScheduledGames' | 'findSchedulesByMatchIds' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSeatedFieldRowIds' | 'findShapeAtPlace' | 'findShapesBySportEvents' | 'findShapesInSeasonSlots' | 'findSlotsStillToLock' | 'findSlotsWithMatchupsKnown' | 'findSquaresGameSlot' | 'findSquaresGames' | 'findParticipantsInSeasonSlots'>;
  /** The Games' provider ids, held only to build the event games reader. */
  readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere'>;
  readonly sportEventRounds: Pick<SportEventRoundRepository, 'findIdByNumber'>;
  readonly sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findAllWithMatchFormats' | 'findContestEvents' | 'findDraftToWarn' | 'findDraftsWithSlotStartingWithin' | 'findNames' | 'findNoticeEvents' | 'findPreviousEditionIds' | 'findRowById' | 'findRowsByIds' | 'findSlots' | 'findWithMatchFormats' | 'findWithRoundCounts'>;
  readonly sportLeagueSeasons: Pick<SportLeagueSeasonRepository, 'findSlotNames'>;
  readonly squadMemberships: Pick<SquadMembershipRepository, 'findBySquads' | 'findByLeagueUsersWithSquadName'>;
  readonly squares: Pick<ContestSquaresRepository, 'findSquares'>;
  readonly standingsEmailPositions: StandingsEmailPositionRepository;
  readonly users: Pick<UserRepository, 'findById' | 'findByIds' | 'findActiveRootAdmins' | 'findActiveByLeague' | 'findActiveCommissioners' | 'findActiveCommissionersAnd' | 'findActiveMembersAmong'>;
}

export function createEntryReminders(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'contestConfigurations' | 'contestEntries' | 'contestEntryPicks' | 'contestEntryRoundMatchPredictions' | 'gamePicks' | 'contestEntrySlotStandings' | 'contests' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'squadMemberships' | 'squares' | 'users'>, options: {
  email: EmailService;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
  /** The app's one tier service (#3004). */
  tiers: EntryReminderDeps['tiers'];
  /** The contests owner's manual sends (#4109). */
  sends: EntryReminderDeps['sends'];
}): EntryReminders {
  return new EntryReminders({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    configurations: ports.contestConfigurations,
    eventGames: createEventGamesReader(ports),
    slotStandings: ports.contestEntrySlotStandings,
    entries: ports.contestEntries,
    picks: ports.contestEntryPicks,
    predictions: ports.contestEntryRoundMatchPredictions,
    gamePicks: ports.gamePicks,
    squares: ports.squares,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createContestNotices(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'contestConfigurations' | 'contestEntries' | 'contests' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  /** Builds each contest's email job an event change writes (#1458); only the app's own notices tell event changes. */
  jobs?: JobRequests;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The app's one tier service (#3004). */
  tiers: ContestNoticeDeps['tiers'];
}): ContestNotices {
  return new ContestNotices({ now: systemClock,
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    contests: ports.contests,
    configurations: ports.contestConfigurations,
    sportEvents: ports.sportEvents,
    eventGames: createEventGamesReader(ports),
    entries: ports.contestEntries,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

/** The handlers of the contest email jobs (#1387, #1458), over `notices`. */
export function createContestEmailJobs(ports: Pick<NotificationPorts, 'contestConfigurations' | 'entriesWithSquads' | 'contestEntryStandings' | 'contests' | 'emailMessages' | 'slotTiebreakers' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents'>, options: {
  notices: Pick<ContestNotices, 'contestStarted' | 'contestSettled' | 'contestEventChanged' | 'contestResultsCorrected'>;
  logger: FastifyBaseLogger;
  /** EMAIL_CONFIG as it stands, for the reschedule notice gap a moved lock waits out (#3440). */
  readEmailConfig: ContestEmailJobDeps['readEmailConfig'];
}): ContestEmailJobs {
  return new ContestEmailJobs({ now: systemClock,
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    configurations: ports.contestConfigurations,
    finalStandings: {
      configurations: ports.contestConfigurations,
      standings: ports.contestEntryStandings,
      entriesWithSquads: ports.entriesWithSquads,
    },
    eventGames: createEventGamesReader(ports),
    slots: ports.slotTiebreakers,
    messages: ports.emailMessages,
    ...options,
  });
}

export function createCommissionerNotices(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'contestConfigurations' | 'contestEntryStandings' | 'contests' | 'leagueFavoriteSportLeagues' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents' | 'users'>, options: {
  email: EmailService;
  /** Where a league's job queues one job per notice due (#3069): the commissioner notices schedule's own door. */
  jobs: ScheduleRunJobs;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The event pages an event's notice links to: the app's one event page service. */
  eventPages: CommissionerNoticeDeps['eventPages'];
  /** The default setups' offerings the notices are about (#3955), built by the steps Create contest's are: the app's one notices offerings reader. */
  offerings: CommissionerNoticeDeps['offerings'];
  /** How many leagues one run of the sweep takes. */
  pageSize: number;
}): CommissionerNotices {
  return new CommissionerNotices({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    sportEvents: ports.sportEvents,
    contests: ports.contests,
    configurations: ports.contestConfigurations,
    eventGames: createEventGamesReader(ports),
    leagues: ports.leagues,
    favorites: ports.leagueFavoriteSportLeagues,
    users: ports.users,
    standings: ports.contestEntryStandings,
    ...options,
  });
}

export function createContestExpandedNotices(ports: Pick<NotificationPorts, 'leagueMemberships' | 'leagues' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): ContestExpandedNotices {
  return new ContestExpandedNotices({
    leagues: ports.leagues,
    memberships: ports.leagueMemberships,
    users: ports.users,
    ...options,
  });
}

export function createDraftEventNotices(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'sportEvents' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The app's event service, which judges whether a draft is ready to release. */
  releaseReadiness: DraftEventNoticeDeps['releaseReadiness'];
}): DraftEventNotices {
  return new DraftEventNotices({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    sportEvents: ports.sportEvents,
    users: ports.users,
    ...options,
  });
}

export function createSlotResettleNotices(ports: Pick<NotificationPorts, 'sportEvents' | 'sportLeagueSeasons' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): SlotResettleNotices {
  return new SlotResettleNotices({
    users: ports.users,
    sportEvents: ports.sportEvents,
    seasons: ports.sportLeagueSeasons,
    ...options,
  });
}

export function createEntryReceipts(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'leagues' | 'sportEvents' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): EntryReceipts {
  return new EntryReceipts({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    leagues: ports.leagues,
    sportEvents: ports.sportEvents,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

/** Live standings (#877), told by jobs a results write queues (#2849), not by a sweep. */
export function createLiveStandings(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'eventSetSlots' | 'contestTypeDefinitions' | 'scoringFamilyDefinitions' | 'sportEventParticipants' | 'contestEntrySlotStandings' | 'contests' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEventRounds' | 'sportEvents' | 'squadMemberships' | 'standingsEmailPositions' | 'users'>, options: {
  email: EmailService;
  jobs: JobRequests;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
  /** The app's one contest service (#3004): live standings read each contest's leaderboard through it. */
  leaderboards: LiveStandingsDeps['leaderboards'];
}): LiveStandings {
  return new LiveStandings({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    contestTypeDefinitions: ports.contestTypeDefinitions,
    scoringFamilyDefinitions: ports.scoringFamilyDefinitions,
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    eventField: createEventFieldReader(ports),
    slotStandings: ports.contestEntrySlotStandings,
    eventGames: createEventGamesReader(ports),
    rounds: ports.sportEventRounds,
    positions: ports.standingsEmailPositions,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createMemberJoinedNotices(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'leagueMemberships' | 'leagues' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): MemberJoinedNotices {
  return new MemberJoinedNotices({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    memberships: ports.leagueMemberships,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createPlanPreviewNotices(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'leagues' | 'users'>, options: {
  email: EmailService;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
}): PlanPreviewNotices {
  return new PlanPreviewNotices({
    emailTemplateDefinitions: ports.emailTemplateDefinitions,
    leagues: ports.leagues,
    users: ports.users,
    ...options,
  });
}

/**
 * Every clock-driven email's sweep but the Sweepstakes receipts' (#3415), each kind named for the
 * sweep and lock of its own it runs on (`DueNotificationsScheduler`). A sweep only finds what is
 * due and queues the jobs that act on it, so each is built from its due reads and the job starter
 * alone: no email sender and no writer. Each kind's job handler is built apart, for the runner.
 */
export function createDueNotificationSweeps(ports: Pick<NotificationPorts, 'emailTemplateDefinitions' | 'contestConfigurations' | 'contests' | 'leagueFavoriteSportLeagues' | 'leagueMemberships' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRoundMatchGames' | 'sportEvents'>, options: {
  /** The told checks only: the sweeps send nothing. */
  email: Pick<EmailService, 'toldAbout' | 'leaguesToldAbout'>;
  /** Each sweep's own door onto the job queue (#3152, #4529): its timer starts each job, as a run of that schedule. */
  scheduleJobs: (schedule: JobSchedule) => ScheduleRunJobs;
  readConfig: () => EmailConfig;
  /** The default setups' offerings the notices are about (#3955), built by the steps Create contest's are: the app's one notices offerings reader. */
  offerings: CommissionerNoticesDueDeps['offerings'];
  /** How many leagues one run of the commissioner notices' sweep takes. */
  pageSize: number;
  logger?: FastifyBaseLogger;
}): NamedDueNotifications[] {
  const { email, scheduleJobs, readConfig, logger } = options;
  return [
    { kind: DueNotificationKind.ENTRY_REMINDERS, notifications: new EntryRemindersSweep({ contests: ports.contests, readConfig, jobs: scheduleJobs(JobSchedule.ENTRY_REMINDERS), logger }) },
    {
      kind: DueNotificationKind.COMMISSIONER_NOTICES,
      notifications: new CommissionerNoticesSweep({
        emailTemplateDefinitions: ports.emailTemplateDefinitions,
        sportEvents: ports.sportEvents,
        contests: ports.contests,
        configurations: ports.contestConfigurations,
        eventGames: createEventGamesReader(ports),
        leagues: ports.leagues,
        favorites: ports.leagueFavoriteSportLeagues,
        offerings: options.offerings,
        pageSize: options.pageSize,
        readConfig,
        email,
        jobs: scheduleJobs(JobSchedule.COMMISSIONER_NOTICES),
      }),
    },
    { kind: DueNotificationKind.DRAFT_EVENT_NOTICES, notifications: new DraftEventNoticesSweep({ emailTemplateDefinitions: ports.emailTemplateDefinitions, sportEvents: ports.sportEvents, email, jobs: scheduleJobs(JobSchedule.DRAFT_EVENT_NOTICES), logger }) },
    { kind: DueNotificationKind.MEMBER_JOINED_NOTICES, notifications: new MemberJoinedNoticesSweep({ memberships: ports.leagueMemberships, email, readConfig, jobs: scheduleJobs(JobSchedule.MEMBER_JOINED_NOTICES) }) },
    { kind: DueNotificationKind.PLAN_PREVIEW_NOTICES, notifications: new PlanPreviewNoticesSweep({ emailTemplateDefinitions: ports.emailTemplateDefinitions, leagues: ports.leagues, email, readConfig, jobs: scheduleJobs(JobSchedule.PLAN_PREVIEW_NOTICES) }) },
  ];
}

/**
 * Builds the notification emails (#845) from their Prisma adapters: the clock-driven ones for
 * sweeps of their own (`DueNotificationsScheduler`), and the contest milestone ones for the
 * services that move a contest.
 */

import { systemClock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailService } from '../email';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { createEventFieldReader } from '../events/wiring';
import type { EventFieldCache } from '../events/event-field-cache';
import { CommissionerNotices, type CommissionerNoticeDeps } from './commissioner-notices';
import { ContestExpandedNotices } from './contest-expanded-notices';
import { ContestEmailJobs } from './contest-email-jobs';
import { ContestNotices, type ContestNoticeDeps } from './contest-notices';
import { DraftEventNotices, type DraftEventNoticeDeps } from './draft-event-notices';
import { EntryReceipts } from './entry-receipts';
import { EntryReminders, type EntryReminderDeps } from './entry-reminders';
import { LiveStandings, type LiveStandingsDeps } from './live-standings';
import { MemberJoinedNotices } from './member-joined-notices';
import { PlanPreviewNotices } from './plan-preview-notices';
import { SlotResettleNotices } from './slot-resettle-notices';
import { LeaguePlanService } from '../plans/league-plan-service';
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
  LeagueFavoriteSportLeagueRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SlotTiebreakerRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SquadMembershipRepository,
  StandingsEmailPositionRepository,
  UserRepository,
} from '@poolmaster/shared/db';

/** The ports this module's factories read, named as the composition root names them (#3004). */
export interface NotificationPorts {
  readonly contestConfigurations: ContestConfigurationRepository;
  readonly contestEntries: ContestEntryRepository;
  readonly contestEntryPicks: ContestEntryPickRepository;
  readonly contestEntryRoundMatchPredictions: ContestEntryRoundMatchPredictionRepository;
  readonly contestEntrySlotStandings: ContestEntrySlotStandingRepository;
  readonly contestEntryStandings: ContestEntryStandingRepository;
  readonly contests: ContestRepository;
  readonly leagueFavoriteSportLeagues: LeagueFavoriteSportLeagueRepository;
  readonly leagueMemberships: LeagueMembershipRepository;
  readonly leagues: LeagueRepository;
  readonly slotTiebreakers: SlotTiebreakerRepository;
  readonly sportEventParticipants: SportEventParticipantRepository;
  readonly sportEventRoundMatches: SportEventRoundMatchRepository;
  readonly sportEventRounds: SportEventRoundRepository;
  readonly sportEvents: SportEventRepository;
  readonly sportLeagueSeasons: SportLeagueSeasonRepository;
  readonly sportLeagues: SportLeagueRepository;
  readonly squadMemberships: SquadMembershipRepository;
  readonly squares: ContestSquaresRepository;
  readonly standingsEmailPositions: StandingsEmailPositionRepository;
  readonly users: UserRepository;
}

export function createEntryReminders(ports: Pick<NotificationPorts, 'contestConfigurations' | 'contestEntries' | 'contestEntryPicks' | 'contestEntryRoundMatchPredictions' | 'contests' | 'leagueMemberships' | 'leagues' | 'sportEventRoundMatches' | 'sportEvents' | 'sportLeagues' | 'squadMemberships' | 'squares' | 'users'>, options: {
  email: EmailService;
  /** Where the sweep queues each contest's check (#2848). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
  /** The app's one tier service (#3004). */
  tiers: EntryReminderDeps['tiers'];
}): EntryReminders {
  return new EntryReminders({
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    configurations: ports.contestConfigurations,
    matches: ports.sportEventRoundMatches,
    entries: ports.contestEntries,
    picks: ports.contestEntryPicks,
    predictions: ports.contestEntryRoundMatchPredictions,
    sportLeagues: ports.sportLeagues,
    squares: ports.squares,
    leagues: ports.leagues,
    memberships: ports.leagueMemberships,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createContestNotices(ports: Pick<NotificationPorts, 'contestConfigurations' | 'contestEntries' | 'contests' | 'leagueMemberships' | 'leagues' | 'sportEventRoundMatches' | 'sportEvents' | 'sportLeagues' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  /** Where an event change queues each contest's email job (#1458); only the app's own notices tell event changes. */
  jobs?: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The app's one tier service (#3004). */
  tiers: ContestNoticeDeps['tiers'];
}): ContestNotices {
  return new ContestNotices({ now: systemClock,
    contests: ports.contests,
    configurations: ports.contestConfigurations,
    sportEvents: ports.sportEvents,
    sportLeagues: ports.sportLeagues,
    matches: ports.sportEventRoundMatches,
    entries: ports.contestEntries,
    leagues: ports.leagues,
    memberships: ports.leagueMemberships,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

/** The handlers of the contest email jobs (#1387, #1458), over `notices`. */
export function createContestEmailJobs(ports: Pick<NotificationPorts, 'contestConfigurations' | 'contestEntries' | 'contestEntryStandings' | 'contests' | 'slotTiebreakers' | 'sportEventRoundMatches' | 'sportEvents'>, options: {
  notices: Pick<ContestNotices, 'contestStarted' | 'contestSettled' | 'contestEventChanged' | 'contestReopened' | 'contestResultsCorrected'>;
  logger: FastifyBaseLogger;
}): ContestEmailJobs {
  return new ContestEmailJobs({ now: systemClock,
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    finalStandings: {
      configurations: ports.contestConfigurations,
      standings: ports.contestEntryStandings,
      entries: ports.contestEntries,
    },
    matches: ports.sportEventRoundMatches,
    slots: ports.slotTiebreakers,
    ...options,
  });
}

export function createCommissionerNotices(ports: Pick<NotificationPorts, 'contestConfigurations' | 'contestEntryStandings' | 'contests' | 'leagueFavoriteSportLeagues' | 'leagueMemberships' | 'leagues' | 'sportEventRoundMatches' | 'sportEvents' | 'sportLeagues' | 'users'>, options: {
  email: EmailService;
  /** Where the sweep queues each league's notices (#2850). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The event pages an event's notice links to: the app's one event page service. */
  eventPages: CommissionerNoticeDeps['eventPages'];
  /** The offerings Create contest offers, read the same way (#2020): the app's one offerings reader. */
  offerings: CommissionerNoticeDeps['offerings'];
}): CommissionerNotices {
  return new CommissionerNotices({
    sportEvents: ports.sportEvents,
    contests: ports.contests,
    configurations: ports.contestConfigurations,
    matches: ports.sportEventRoundMatches,
    leagues: ports.leagues,
    favorites: ports.leagueFavoriteSportLeagues,
    sportLeagues: ports.sportLeagues,
    memberships: ports.leagueMemberships,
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

export function createDraftEventNotices(ports: Pick<NotificationPorts, 'sportEvents' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The app's event service, which judges whether a draft is ready to release. */
  releaseReadiness: DraftEventNoticeDeps['releaseReadiness'];
  /** Where the sweep queues each draft's warning job (#2917). */
  jobs: DraftEventNoticeDeps['jobs'];
}): DraftEventNotices {
  return new DraftEventNotices({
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

export function createEntryReceipts(ports: Pick<NotificationPorts, 'leagues' | 'sportLeagues' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): EntryReceipts {
  return new EntryReceipts({
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    sportLeagues: ports.sportLeagues,
    ...options,
  });
}

/** Live standings (#877), told by jobs a results write queues (#2849), not by a sweep. */
export function createLiveStandings(ports: Pick<NotificationPorts, 'sportEventParticipants' | 'contestEntrySlotStandings' | 'contests' | 'leagueMemberships' | 'leagues' | 'sportEventRoundMatches' | 'sportEventRounds' | 'sportEvents' | 'sportLeagues' | 'squadMemberships' | 'standingsEmailPositions' | 'users'>, options: {
  email: EmailService;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
  /** The app's one contest service (#3004): live standings read each contest's leaderboard through it. */
  leaderboards: LiveStandingsDeps['leaderboards'];
  /** The app's one event field cache, built in index.ts (#1163). */
  fieldCache: EventFieldCache;
}): LiveStandings {
  return new LiveStandings({
    contests: ports.contests,
    sportEvents: ports.sportEvents,
    eventParticipants: createEventFieldReader(ports, options.fieldCache),
    slotStandings: ports.contestEntrySlotStandings,
    matches: ports.sportEventRoundMatches,
    rounds: ports.sportEventRounds,
    sportLeagues: ports.sportLeagues,
    positions: ports.standingsEmailPositions,
    leagues: ports.leagues,
    memberships: ports.leagueMemberships,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createMemberJoinedNotices(ports: Pick<NotificationPorts, 'leagueMemberships' | 'leagues' | 'squadMemberships' | 'users'>, options: {
  email: EmailService;
  /** Where the sweep queues each league's next day email (#2851). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): MemberJoinedNotices {
  return new MemberJoinedNotices({
    memberships: ports.leagueMemberships,
    leagues: ports.leagues,
    squadMemberships: ports.squadMemberships,
    users: ports.users,
    ...options,
  });
}

export function createPlanPreviewNotices(ports: Pick<NotificationPorts, 'leagueMemberships' | 'leagues' | 'users'>, options: {
  email: EmailService;
  /** Where the sweep queues each league's reminder (#2852). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
}): PlanPreviewNotices {
  const leagues = ports.leagues;
  return new PlanPreviewNotices({
    leagues,
    plans: new LeaguePlanService({ now: systemClock, leagues, planEntitlements: options.planEntitlements, logger: options.logger }),
    memberships: ports.leagueMemberships,
    users: ports.users,
    ...options,
  });
}

/**
 * Every clock-driven email, each kind named for the sweep and lock of its own it runs on
 * (`DueNotificationsScheduler`). Each is the app's own instance, whose jobs the runner also hands
 * it (#2847); `memberJoined` is the routes' own too, so a join and the sweep share one.
 */
export function createDueNotifications(options: {
  memberJoined: MemberJoinedNotices;
  /** The app's own entry reminders, whose jobs the runner hands each contest's check (#2848). */
  entryReminders: EntryReminders;
  /** The app's own preview notices, whose jobs the runner hands each league's reminder (#2852). */
  planPreviewNotices: PlanPreviewNotices;
  /** The app's own commissioner notices, whose jobs the runner hands each league's notices (#2850). */
  commissionerNotices: CommissionerNotices;
  /** The app's own draft event notices, whose jobs the runner hands each draft's warning (#2917). */
  draftEventNotices: DraftEventNotices;
}): NamedDueNotifications[] {
  return [
    { kind: DueNotificationKind.ENTRY_REMINDERS, notifications: options.entryReminders },
    { kind: DueNotificationKind.COMMISSIONER_NOTICES, notifications: options.commissionerNotices },
    { kind: DueNotificationKind.DRAFT_EVENT_NOTICES, notifications: options.draftEventNotices },
    { kind: DueNotificationKind.MEMBER_JOINED_NOTICES, notifications: options.memberJoined },
    { kind: DueNotificationKind.PLAN_PREVIEW_NOTICES, notifications: options.planPreviewNotices },
  ];
}

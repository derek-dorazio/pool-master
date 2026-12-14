/**
 * Builds the notification emails (#845) from their Prisma adapters: the clock-driven ones for
 * sweeps of their own (`DueNotificationsScheduler`), and the contest milestone ones for the
 * services that move a contest.
 */

import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  PrismaContestConfigurationRepository,
  PrismaContestEntrySlotStandingRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryPickRepository,
  PrismaContestEntryRepository,
  PrismaContestEntryStandingRepository,
  PrismaContestRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaLeagueFavoriteSportLeagueRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventRepository,
  PrismaSportLeagueRepository,
  PrismaSquadMembershipRepository,
  PrismaSquaresRepository,
  PrismaStandingsEmailPositionRepository,
  PrismaUserRepository,
} from '../../adapters';
import { PrismaSportLeagueSeasonRepository } from '../../adapters/prisma-sport-league-season-repository';
import { PrismaSlotTiebreakerRepository } from '../../adapters/prisma-slot-tiebreaker-repository';
import { createContestService } from '../contests/wiring';
import { createContestOfferingsReader } from '../contest-management/wiring';
import type { EmailService } from '../email';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { createEventFieldReader, createSportEventTierService } from '../events/wiring';
import { CommissionerNotices, type CommissionerNoticeDeps } from './commissioner-notices';
import { ContestExpandedNotices } from './contest-expanded-notices';
import { ContestEmailJobs } from './contest-email-jobs';
import { ContestNotices } from './contest-notices';
import { DraftEventNotices, type DraftEventNoticeDeps } from './draft-event-notices';
import { EntryReceipts } from './entry-receipts';
import { EntryReminders } from './entry-reminders';
import { LiveStandings } from './live-standings';
import { MemberJoinedNotices } from './member-joined-notices';
import { PlanPreviewNotices } from './plan-preview-notices';
import { SlotResettleNotices } from './slot-resettle-notices';
import { LeaguePlanService } from '../plans/league-plan-service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { DueNotificationKind, type NamedDueNotifications } from './due-notifications-scheduler';

export function createEntryReminders(prisma: PrismaClient, options: {
  email: EmailService;
  /** Where the sweep queues each contest's check (#2848). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): EntryReminders {
  return new EntryReminders({
    contests: new PrismaContestRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    picks: new PrismaContestEntryPickRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
    tiers: createSportEventTierService(prisma, options.logger),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    squares: new PrismaSquaresRepository(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

export function createContestNotices(prisma: PrismaClient, options: {
  email: EmailService;
  /** Where an event change queues each contest's email job (#1458); only the app's own notices tell event changes. */
  jobs?: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): ContestNotices {
  return new ContestNotices({ now: systemClock,
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    tiers: createSportEventTierService(prisma, options.logger),
    entries: new PrismaContestEntryRepository(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

/** The handlers of the contest email jobs (#1387, #1458), over `notices`. */
export function createContestEmailJobs(prisma: PrismaClient, options: {
  notices: Pick<ContestNotices, 'contestStarted' | 'contestSettled' | 'contestEventChanged' | 'contestReopened' | 'contestResultsCorrected'>;
  logger: FastifyBaseLogger;
}): ContestEmailJobs {
  return new ContestEmailJobs({ now: systemClock,
    contests: new PrismaContestRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    finalStandings: {
      configurations: new PrismaContestConfigurationRepository(prisma),
      standings: new PrismaContestEntryStandingRepository(prisma),
      entries: new PrismaContestEntryRepository(prisma),
    },
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    slots: new PrismaSlotTiebreakerRepository(prisma),
    ...options,
  });
}

export function createCommissionerNotices(prisma: PrismaClient, options: {
  email: EmailService;
  /** Where the sweep queues each league's notices (#2850). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The event pages an event's notice links to: the app's one event page service. */
  eventPages: CommissionerNoticeDeps['eventPages'];
}): CommissionerNotices {
  return new CommissionerNotices({
    sportEvents: new PrismaSportEventRepository(prisma),
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    offerings: createContestOfferingsReader(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    favorites: new PrismaLeagueFavoriteSportLeagueRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    users: new PrismaUserRepository(prisma),
    standings: new PrismaContestEntryStandingRepository(prisma),
    ...options,
  });
}

export function createContestExpandedNotices(prisma: PrismaClient, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): ContestExpandedNotices {
  return new ContestExpandedNotices({
    leagues: new PrismaLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

export function createDraftEventNotices(prisma: PrismaClient, options: {
  email: EmailService;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  /** The app's event service, which judges whether a draft is ready to release. */
  releaseReadiness: DraftEventNoticeDeps['releaseReadiness'];
  /** Where the sweep queues each draft's warning job (#2917). */
  jobs: DraftEventNoticeDeps['jobs'];
}): DraftEventNotices {
  return new DraftEventNotices({
    sportEvents: new PrismaSportEventRepository(prisma),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

export function createSlotResettleNotices(prisma: PrismaClient, options: {
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): SlotResettleNotices {
  return new SlotResettleNotices({
    users: new PrismaUserRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    ...options,
  });
}

export function createEntryReceipts(prisma: PrismaClient, options: {
  email: EmailService;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}): EntryReceipts {
  return new EntryReceipts({
    leagues: new PrismaLeagueRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    ...options,
  });
}

/** Live standings (#877), told by jobs a results write queues (#2849), not by a sweep. */
export function createLiveStandings(prisma: PrismaClient, options: {
  email: EmailService;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
}): LiveStandings {
  return new LiveStandings({
    contests: new PrismaContestRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    eventParticipants: createEventFieldReader(prisma),
    slotStandings: new PrismaContestEntrySlotStandingRepository(prisma),
    leaderboards: createContestService(prisma, options.logger, { planEntitlements: options.planEntitlements }),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    rounds: new PrismaSportEventRoundRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    positions: new PrismaStandingsEmailPositionRepository(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

export function createMemberJoinedNotices(prisma: PrismaClient, options: {
  email: EmailService;
  /** Where the sweep queues each league's next day email (#2851). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
}): MemberJoinedNotices {
  return new MemberJoinedNotices({
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    leagues: new PrismaLeagueRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    ...options,
  });
}

export function createPlanPreviewNotices(prisma: PrismaClient, options: {
  email: EmailService;
  /** Where the sweep queues each league's reminder (#2852). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  readConfig: () => EmailConfig;
  appBaseUrl: string;
  logger: FastifyBaseLogger;
  planEntitlements: PlanEntitlementsService;
}): PlanPreviewNotices {
  const leagues = new PrismaLeagueRepository(prisma);
  return new PlanPreviewNotices({
    leagues,
    plans: new LeaguePlanService({ now: systemClock, leagues, planEntitlements: options.planEntitlements, logger: options.logger }),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    users: new PrismaUserRepository(prisma),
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

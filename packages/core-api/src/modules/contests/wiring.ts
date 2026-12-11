/**
 * The constructions of the contest services (#247), so each route module and the lifecycle
 * wiring build them one way, from ports.
 */
import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import { FinalBoxScoreWait, type FinalBoxScoreWaitDeps } from '../ingestion/stats/final-box-score-wait';
import { PrismaGamePlayerStatRepository } from '../../adapters/prisma-game-player-stat-repository';
import type { PrismaClient } from '@prisma/client';
import { PrismaGamePlayerScoreRepository } from '../../adapters/prisma-game-player-score-repository';
import type { FastifyBaseLogger } from 'fastify';
import {
  PrismaBackgroundJobRepository,
  PrismaContestConfigurationRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryPickRepository,
  PrismaContestEntryRepository,
  PrismaContestEntrySlotStandingRepository,
  PrismaContestExpansionRepository,
  PrismaContestEntryStandingRepository,
  PrismaContestLeaderboardSnapshotRepository,
  PrismaContestRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaParticipantRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportLeagueRepository,
  PrismaSquadMembershipRepository,
  PrismaSquadRepository,
  PrismaSquaresRepository,
  PrismaUserRepository,
  PrismaPollRankReader,
} from '../../adapters';
import type { EmailService } from '../email';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { createEventFieldReader, createSportEventTierService } from '../events/wiring';
import type { EventFieldReads } from '../events/event-field-reader';
import { ContestSettlementService } from './contest-settlement-service';
import type { BracketStandingsReadDeps } from './bracket-standings';
import { PrismaBracketSeatRepository } from '../../adapters/prisma-bracket-seat-repository';
import { ContestService } from './service';
import { readLeaderboardSnapshotMaxAgeMs } from './leaderboard-snapshots';
import { JobLeaderboardRebuilds } from './leaderboard-rebuild-job-requests';
import { createChampionshipService } from '../championship/wiring';
import { BackgroundJobQueue } from '../background-jobs';
import type { DomainEvents } from '../domain-events';
import { currentJobStart } from '../../core/job-start';

/** The bracket, pick'em (with a ranked pick'em's polls, #2165) and survivor reads, plus the batched match read the season leaderboards take (#762). */
function createContestLeaderboardReadDeps(
  prisma: PrismaClient,
): BracketStandingsReadDeps & {
  eventParticipants: EventFieldReads;
  matches: PrismaSportEventRoundMatchRepository;
  predictions: PrismaContestEntryRoundMatchPredictionRepository;
  polls: PrismaPollRankReader;
} {
  return {
    eventParticipants: createEventFieldReader(prisma),
    compositeTotals: new PrismaGamePlayerScoreRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    picks: new PrismaContestEntryPickRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    seats: new PrismaBracketSeatRepository(prisma),
    polls: new PrismaPollRankReader(prisma),
  };
}

/** How old a stored leaderboard may be before a read computes it again (#1435). */
const leaderboardSnapshotMaxAgeMs = readLeaderboardSnapshotMaxAgeMs(process.env);

export function createContestService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  options: { planEntitlements: PlanEntitlementsService; email?: EmailService; appBaseUrl?: string },
): ContestService {
  return new ContestService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(prisma),
    contests: new PrismaContestRepository(prisma),
    standings: new PrismaContestEntryStandingRepository(prisma),
    slotStandings: new PrismaContestEntrySlotStandingRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squads: new PrismaSquadRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    users: new PrismaUserRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    fieldRows: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    tiers: createSportEventTierService(prisma, logger),
    planEntitlements: options.planEntitlements,
    expansions: new PrismaContestExpansionRepository(prisma),
    logger,
    email: options.email,
    appBaseUrl: options.appBaseUrl,
    leaderboardSnapshots: new PrismaContestLeaderboardSnapshotRepository(prisma),
    leaderboardSnapshotMaxAgeMs,
    // Stale stored boards that my entries or a cup's projection computed are rebuilt by a job
    // (#1788), which the runner on any task claims on its next poll.
    leaderboardRebuilds: new JobLeaderboardRebuilds(new BackgroundJobQueue({ now: systemClock, jobs: new PrismaBackgroundJobRepository(prisma), currentStart: currentJobStart })),
  });
}

export function createContestSettlementService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger | undefined,
  options: {
    /** What follows settlement's writes (#1949, #1973): the app's one handler map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
    /** The box score reads a contest picking players asks for while it waits on them (#2670). */
    jobs: FinalBoxScoreWaitDeps['jobs'];
    /** Where a final box score overdue is raised (#2670). */
    findings: FinalBoxScoreWaitDeps['findings'];
  },
): ContestSettlementService {
  return new ContestSettlementService({
    now: systemClock,
    ...createContestLeaderboardReadDeps(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    contests: new PrismaContestRepository(prisma),
    standings: new PrismaContestEntryStandingRepository(prisma),
    slotStandings: new PrismaContestEntrySlotStandingRepository(prisma),
    squares: new PrismaSquaresRepository(prisma),
    championship: createChampionshipService(prisma, logger),
    domainEvents: options.domainEvents,
    finalBoxScores: new FinalBoxScoreWait({ now: systemClock, stats: new PrismaGamePlayerStatRepository(prisma), jobs: options.jobs, findings: options.findings }),
    logger,
  });
}

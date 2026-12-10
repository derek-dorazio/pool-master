/**
 * Builds `SelectionService` (#324), its draw receipts step (#1171) and `PredictionService` (#716)
 * from their Prisma adapters — the module's composition root, the one place that knows both a
 * port and its implementation.
 */

import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import type { DomainEvents } from '../domain-events';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { PrismaBracketSeatRepository } from '../../adapters/prisma-bracket-seat-repository';
import {
  PrismaContestConfigurationRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryPickRepository,
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaLeagueMembershipRepository,
  PrismaParticipantRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaContestEntryStandingRepository,
  PrismaSquadMembershipRepository,
  PrismaSquaresRepository,
  PrismaPollRankReader,
} from '../../adapters';
import { ContestEntryPickService } from '../contest-entry-picks';
import { createContestService } from '../contests/wiring';
import type { EmailService } from '../email';
import { createSportEventTierService } from '../events/wiring';
import { createEntryReceipts } from '../notifications/wiring';
import { DrawReceipts } from './draw-receipts';
import { PredictionService } from './prediction-service';
import { SelectionService } from './service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { SquaresService } from './squares-service';

export function createSelectionService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  options: { planEntitlements: PlanEntitlementsService; domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>; email?: EmailService; appBaseUrl?: string },
): SelectionService {
  return new SelectionService({
    now: systemClock,
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    picks: new PrismaContestEntryPickRepository(prisma),
    // Module-scoped, one per fastify register (plans/117 §7.1): the one pick-write path.
    pickWrites: new ContestEntryPickService(prisma, logger),
    tiers: createSportEventTierService(prisma, logger),
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    entryReceipts: createContestService(prisma, logger, options),
    domainEvents: options.domainEvents,
    logger,
  });
}

/** The clock-driven sweep that queues sweepstakes draws' receipts jobs (#1171, #2853), and their handler. */
export function createDrawReceipts(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  options: { planEntitlements: PlanEntitlementsService; domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>; email: EmailService; appBaseUrl: string; jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'> },
): DrawReceipts {
  return new DrawReceipts({
    contests: new PrismaContestRepository(prisma),
    selections: createSelectionService(prisma, logger, options),
    jobs: options.jobs,
    logger,
  });
}

export function createPredictionService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  options: { domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>; email?: EmailService; appBaseUrl?: string },
): PredictionService {
  return new PredictionService({
    now: systemClock,
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
    seats: new PrismaBracketSeatRepository(prisma),
    polls: new PrismaPollRankReader(prisma),
    ...(options.email && options.appBaseUrl !== undefined && {
      receipts: createEntryReceipts(prisma, { email: options.email, appBaseUrl: options.appBaseUrl, logger }),
    }),
    domainEvents: options.domainEvents,
    logger,
  });
}

export function createSquaresService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  options?: { email?: EmailService; appBaseUrl?: string },
): SquaresService {
  return new SquaresService({
    now: systemClock,
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    squares: new PrismaSquaresRepository(prisma),
    standings: new PrismaContestEntryStandingRepository(prisma),
    ...(options?.email && options.appBaseUrl !== undefined && {
      receipts: createEntryReceipts(prisma, { email: options.email, appBaseUrl: options.appBaseUrl, logger }),
    }),
    logger,
  });
}

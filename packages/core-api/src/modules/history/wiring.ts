/**
 * The one construction of HistoryService (#837) and YearReviewService (#872).
 */
import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import {
  PrismaChampionshipRepository,
  PrismaContestRepository,
  PrismaLeagueChampionshipYearRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaSquadMembershipRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../adapters';
import { createChampionshipService } from '../championship/wiring';
import { createCupService } from '../cups/wiring';
import { readApplicationBaseUrl, type EmailService } from '../email';
import { HistoryService } from './service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { YearReviewService } from './year-review-service';

export function createHistoryService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  planEntitlements: PlanEntitlementsService,
): HistoryService {
  return new HistoryService({
    finishes: new PrismaChampionshipRepository(prisma),
    squads: new PrismaSquadRepository(prisma),
    leagues: new PrismaLeagueRepository(prisma),
    championship: createChampionshipService(prisma, logger),
    cups: createCupService(prisma, logger, planEntitlements),
    closedYears: new PrismaLeagueChampionshipYearRepository(prisma),
    contests: new PrismaContestRepository(prisma),
    now: systemClock,
    logger,
  });
}

/** The YEAR_IN_REVIEW_EMAILS job's service (#2666), as the app and the integration runner build it. */
export function createYearReviewService(prisma: PrismaClient, options: {
  email: EmailService;
  planEntitlements: PlanEntitlementsService;
  logger: FastifyBaseLogger;
}): YearReviewService {
  return new YearReviewService({
    history: createHistoryService(prisma, options.logger, options.planEntitlements),
    leagues: new PrismaLeagueRepository(prisma),
    memberships: new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    users: new PrismaUserRepository(prisma),
    appBaseUrl: readApplicationBaseUrl(process.env),
    ...options,
  });
}

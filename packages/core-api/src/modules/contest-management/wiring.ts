/**
 * The one construction of ContestManagementService. Contest creation lives on the contests
 * module's `createContest` route (#245) and the configuration reads and writes on this module's,
 * so both build the service here rather than each wiring its dependencies.
 */
import { systemClock } from '../../core/clock';
import type { ContestOpenedNotice } from '../notifications/contest-notices';
import type { DomainEvents } from '../domain-events';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import {
  PrismaClutchCardOfferingReader,
  PrismaPollRankReader,
  PrismaPlayerTierSetRepository,
  PrismaContestConfigTemplateRepository,
  PrismaContestConfigurationRepository,
  PrismaContestRepository,
  PrismaLeagueChampionshipYearRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaSportEventSlotTierRepository,
  PrismaSportEventRepository,
} from '../../adapters';
import { PrismaSportLeagueSeasonRepository } from '../../adapters/prisma-sport-league-season-repository';
import { PrismaBracketSeatRepository } from '../../adapters/prisma-bracket-seat-repository';
import { createSportEventTierService } from '../events/wiring';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { ContestOpeningReader } from './contest-opening';
import { createBatchedContestOpeningReader, createContestSportEventReader } from './contest-sport-event-reader';
import { ContestOfferingsReader } from './offerings-reader';
import { ContestManagementService, type ContestManagementServiceDeps } from './service';

/** The cups a new contest is counted in (#841, #2036): the app's one cup service, handed in by the composition root. */
export interface CupsForContestsOptions {
  cupService: ContestManagementServiceDeps['cups'];
}

export function createContestManagementService(
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  planEntitlements: PlanEntitlementsService,
  options: {
    /** What follows a contest's status change (#1949): the app's one handler map, built in index.ts. */
    domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
    /** Who is told a contest has opened (#845); without it, nobody is. */
    contestOpened?: ContestOpenedNotice;
  } & CupsForContestsOptions,
): ContestManagementService {
  const sportEventTierService = createSportEventTierService(prisma, logger);
  return new ContestManagementService({
    now: systemClock,
    contests: new PrismaContestRepository(prisma),
    configTemplates: new PrismaContestConfigTemplateRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    tiers: sportEventTierService,
    logger,
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    sportEventReader: createContestSportEventReader({
      sportEvents: new PrismaSportEventRepository(prisma),
      field: new PrismaSportEventParticipantRepository(prisma),
      tiers: new PrismaSportEventSlotTierRepository(prisma),
      valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
      playerSets: new PrismaPlayerTierSetRepository(prisma),
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      rounds: new PrismaSportEventRoundRepository(prisma),
      seats: new PrismaBracketSeatRepository(prisma),
    }),
    cups: options.cupService,
    planEntitlements,
    championshipYears: new PrismaLeagueChampionshipYearRepository(prisma),
    clutchCardOffering: new PrismaClutchCardOfferingReader(prisma),
    polls: new PrismaPollRankReader(prisma),
    contestOpened: options.contestOpened,
    domainEvents: options.domainEvents,
  });
}

/**
 * What asking whether a setup could open on an event needs (#1007): contest creation's reader,
 * plus the next game a squares contest could still be played on. Its reads are batched (#1316):
 * the events asked about together, as an event page's offers are, are read together, each read
 * once for all of them. Build one for each page read and let it go with it.
 */
export function createContestOpeningReader(prisma: PrismaClient): ContestOpeningReader {
  return createBatchedContestOpeningReader({
    sportEvents: new PrismaSportEventRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    tiers: new PrismaSportEventSlotTierRepository(prisma),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
    playerSets: new PrismaPlayerTierSetRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    rounds: new PrismaSportEventRoundRepository(prisma),
    seats: new PrismaBracketSeatRepository(prisma),
  });
}

/**
 * The one read of the leagues' offerings (#2020), for a caller outside the service: the commissioner
 * notices are about the offerings Create contest offers, read the same way.
 */
export function createContestOfferingsReader(prisma: PrismaClient): ContestOfferingsReader {
  return new ContestOfferingsReader({
    now: systemClock,
    templates: new PrismaContestConfigTemplateRepository(prisma),
    seasons: new PrismaSportLeagueSeasonRepository(prisma),
    sportEvents: createContestSportEventReader({
      sportEvents: new PrismaSportEventRepository(prisma),
      field: new PrismaSportEventParticipantRepository(prisma),
      tiers: new PrismaSportEventSlotTierRepository(prisma),
      valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
      playerSets: new PrismaPlayerTierSetRepository(prisma),
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      rounds: new PrismaSportEventRoundRepository(prisma),
      seats: new PrismaBracketSeatRepository(prisma),
    }),
    clutchCardOffering: new PrismaClutchCardOfferingReader(prisma),
  });
}

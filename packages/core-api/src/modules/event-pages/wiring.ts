/**
 * The one construction of EventPageService (#1007).
 */
import { systemClock } from '../../core/clock';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { PrismaClutchCardOfferingReader, PrismaEventPageRepository, PrismaPlatformScoringProfileRepository, PrismaPollRankReader } from '../../adapters';
import { contestOpening } from '../contest-management/contest-opening';
import { createContestOpeningReader } from '../contest-management/wiring';
import { EventPageService } from './service';

export function createEventPageService(prisma: PrismaClient, logger?: FastifyBaseLogger): EventPageService {
  return new EventPageService({ now: systemClock,
    pages: new PrismaEventPageRepository(prisma),
    openings: () => {
      const reader = createContestOpeningReader(prisma);
      return (sportEventId, setup, now) => contestOpening(reader, sportEventId, setup, now);
    },
    clutchCardOffering: new PrismaClutchCardOfferingReader(prisma),
    polls: new PrismaPollRankReader(prisma),
    scoringProfiles: new PrismaPlatformScoringProfileRepository(prisma),
    logger,
  });
}

/**
 * The tier and pricing (#1844), scoring (#2027) and rating (#2028) profile services, built once for the app and its
 * test harness.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { PrismaPlatformPricingProfileRepository, PrismaPlatformRatingProfileRepository, PrismaPlatformScoringProfileRepository, PrismaPlatformTierProfileRepository } from '../../adapters';
import { PlatformRatingProfileService } from '../player-ratings/rating-profile-service';
import { PlatformScoringProfileService } from '../player-scores/scoring-profile-service';
import {
  PLATFORM_PRICING_PROFILE_KIND,
  ProfileService,
  PLATFORM_TIER_PROFILE_KIND,
  type PlatformPricingProfileService,
  type PlatformTierProfileService,
} from './profile-service';

export function createProfileServices(prisma: PrismaClient, logger?: FastifyBaseLogger): {
  platformTierProfiles: PlatformTierProfileService;
  platformPricingProfiles: PlatformPricingProfileService;
  platformScoringProfiles: PlatformScoringProfileService;
  platformRatingProfiles: PlatformRatingProfileService;
} {
  return {
    platformTierProfiles: new ProfileService({ profiles: new PrismaPlatformTierProfileRepository(prisma), kind: PLATFORM_TIER_PROFILE_KIND, logger }),
    platformPricingProfiles: new ProfileService({ profiles: new PrismaPlatformPricingProfileRepository(prisma), kind: PLATFORM_PRICING_PROFILE_KIND, logger }),
    platformScoringProfiles: new PlatformScoringProfileService({ profiles: new PrismaPlatformScoringProfileRepository(prisma) }),
    platformRatingProfiles: new PlatformRatingProfileService({ profiles: new PrismaPlatformRatingProfileRepository(prisma), logger }),
  };
}

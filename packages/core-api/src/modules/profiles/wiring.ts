/**
 * The tier and pricing (#1844), scoring (#2027), rating (#2028) and points and championship (#2483) profile services, built once for the app and its
 * test harness.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { PrismaChampionshipProfileRepository, PrismaPlatformPricingProfileRepository, PrismaPointsProfileRepository, PrismaPlatformRatingProfileRepository, PrismaPlatformScoringProfileRepository, PrismaPlatformTierProfileRepository } from '../../adapters';
import { PlatformChampionshipSettingsProfileService } from '../championship/platform-profile-service';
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
  platformChampionshipSettingsProfiles: PlatformChampionshipSettingsProfileService;
} {
  return {
    platformTierProfiles: new ProfileService({ profiles: new PrismaPlatformTierProfileRepository(prisma), kind: PLATFORM_TIER_PROFILE_KIND, logger }),
    platformPricingProfiles: new ProfileService({ profiles: new PrismaPlatformPricingProfileRepository(prisma), kind: PLATFORM_PRICING_PROFILE_KIND, logger }),
    platformScoringProfiles: new PlatformScoringProfileService({ profiles: new PrismaPlatformScoringProfileRepository(prisma) }),
    platformRatingProfiles: new PlatformRatingProfileService({ profiles: new PrismaPlatformRatingProfileRepository(prisma), logger }),
    platformChampionshipSettingsProfiles: new PlatformChampionshipSettingsProfileService({
      pointsProfiles: new PrismaPointsProfileRepository(prisma),
      championshipProfiles: new PrismaChampionshipProfileRepository(prisma),
    }),
  };
}

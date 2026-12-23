/**
 * The tier and pricing (#1844), scoring (#2027), rating (#2028), lock (#3080) and points and championship (#2483) profile services, built once for the app and its
 * test harness.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  ChampionshipProfileRepository,
  PlatformPricingProfileRepository,
  PlatformRatingProfileRepository,
  PlatformLockProfileRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PointsProfileRepository,
} from '@poolmaster/shared/db';
import { PlatformChampionshipSettingsProfileService } from '../championship/platform-profile-service';
import { PlatformRatingProfileService } from '../player-ratings/rating-profile-service';
import { PlatformLockProfileService } from '../events/lock-profile-service';
import { PlatformScoringProfileService } from '../player-scores/scoring-profile-service';
import {
  PLATFORM_PRICING_PROFILE_KIND,
  ProfileService,
  PLATFORM_TIER_PROFILE_KIND,
  type PlatformPricingProfileService,
  type PlatformTierProfileService,
} from './profile-service';

/** The profile tables the services read and write, named as the composition root names them (#3004). */
export interface ProfilePorts {
  readonly platformTierProfiles: PlatformTierProfileRepository;
  readonly platformPricingProfiles: PlatformPricingProfileRepository;
  readonly platformScoringProfiles: PlatformScoringProfileRepository;
  readonly platformRatingProfiles: PlatformRatingProfileRepository;
  readonly platformLockProfiles: PlatformLockProfileRepository;
  readonly pointsProfiles: PointsProfileRepository;
  readonly championshipProfiles: ChampionshipProfileRepository;
}

export function createProfileServices(ports: ProfilePorts, logger?: FastifyBaseLogger): {
  platformTierProfiles: PlatformTierProfileService;
  platformPricingProfiles: PlatformPricingProfileService;
  platformScoringProfiles: PlatformScoringProfileService;
  platformRatingProfiles: PlatformRatingProfileService;
  platformLockProfiles: PlatformLockProfileService;
  platformChampionshipSettingsProfiles: PlatformChampionshipSettingsProfileService;
} {
  return {
    platformTierProfiles: new ProfileService({ profiles: ports.platformTierProfiles, kind: PLATFORM_TIER_PROFILE_KIND, logger }),
    platformPricingProfiles: new ProfileService({ profiles: ports.platformPricingProfiles, kind: PLATFORM_PRICING_PROFILE_KIND, logger }),
    platformScoringProfiles: new PlatformScoringProfileService({ profiles: ports.platformScoringProfiles }),
    platformRatingProfiles: new PlatformRatingProfileService({ profiles: ports.platformRatingProfiles, logger }),
    platformLockProfiles: new PlatformLockProfileService({ profiles: ports.platformLockProfiles }),
    platformChampionshipSettingsProfiles: new PlatformChampionshipSettingsProfileService({
      pointsProfiles: ports.pointsProfiles,
      championshipProfiles: ports.championshipProfiles,
    }),
  };
}

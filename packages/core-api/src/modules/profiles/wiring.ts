/**
 * The tier (#1844), scoring (#2027), rating (#2028), lock (#3080) and points and championship (#2483) profile services, built once for the app and its
 * test harness.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  ChampionshipProfileRepository,
  PlatformRatingProfileRepository,
  PlatformLockProfileRepository,
  PlatformScoringProfileRepository,
  PlatformTierProfileRepository,
  PointsProfileRepository,
  SportEventSlotTierRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import { PlatformChampionshipSettingsProfileService } from '../championship/platform-profile-service';
import { PlatformRatingProfileService } from '../player-ratings/rating-profile-service';
import { PlatformLockProfileService } from '../events/lock-profile-service';
import { PlatformScoringProfileService } from '../player-scores/scoring-profile-service';
import {
  ProfileService,
  PLATFORM_TIER_PROFILE_KIND,
  type PlatformTierProfileService,
} from './profile-service';

/** The profile tables the services read and write, and the counts of what names a profile, named as the composition root names them (#3004). */
export interface ProfilePorts {
  readonly platformTierProfiles: Pick<PlatformTierProfileRepository, 'create' | 'deleteUnlessUsed' | 'findAll' | 'findById' | 'findBySportLeague'>;
  readonly platformScoringProfiles: Pick<PlatformScoringProfileRepository, 'findAll'>;
  readonly platformRatingProfiles: Pick<PlatformRatingProfileRepository, 'findAll'>;
  readonly platformLockProfiles: Pick<PlatformLockProfileRepository, 'findAll'>;
  readonly pointsProfiles: Pick<PointsProfileRepository, 'findPlatform'>;
  readonly championshipProfiles: Pick<ChampionshipProfileRepository, 'findAll'>;
  /** How many sport leagues name each profile, by kind. */
  readonly sportLeagues: Pick<SportLeagueRepository, 'countNamingTierProfiles' | 'countNamingScoringProfiles' | 'countNamingRatingProfiles' | 'countNamingLockProfiles'>;
  /** How many event slots were tiered with a profile. */
  readonly sportEventSlotTiers: Pick<SportEventSlotTierRepository, 'countSlotsNamingTierProfile'>;
}

export function createProfileServices(ports: ProfilePorts, logger?: FastifyBaseLogger): {
  platformTierProfiles: PlatformTierProfileService;
  platformScoringProfiles: PlatformScoringProfileService;
  platformRatingProfiles: PlatformRatingProfileService;
  platformLockProfiles: PlatformLockProfileService;
  platformChampionshipSettingsProfiles: PlatformChampionshipSettingsProfileService;
} {
  const { sportLeagues } = ports;
  return {
    platformTierProfiles: new ProfileService({
      profiles: ports.platformTierProfiles,
      kind: PLATFORM_TIER_PROFILE_KIND,
      countSportLeagues: (ids) => sportLeagues.countNamingTierProfiles(ids),
      countEventSlots: (id) => ports.sportEventSlotTiers.countSlotsNamingTierProfile(id),
      logger,
    }),
    platformScoringProfiles: new PlatformScoringProfileService({ profiles: ports.platformScoringProfiles, sportLeagues }),
    platformRatingProfiles: new PlatformRatingProfileService({ profiles: ports.platformRatingProfiles, sportLeagues }),
    platformLockProfiles: new PlatformLockProfileService({ profiles: ports.platformLockProfiles, sportLeagues }),
    platformChampionshipSettingsProfiles: new PlatformChampionshipSettingsProfileService({
      pointsProfiles: ports.pointsProfiles,
      championshipProfiles: ports.championshipProfiles,
    }),
  };
}

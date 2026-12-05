/**
 * The platform's points and championship profiles (#2483) as the root admin reads them. A
 * migration seeds them and nothing changes one once made (#2364): a league selects a profile by id.
 */

import type { ChampionshipProfileRepository, PointsProfileRepository } from '@poolmaster/shared/db';
import type { ChampionshipProfile, PlatformPointsProfile } from '@poolmaster/shared/domain';

/** The root admin's read of the profiles a league's championship settings pick from. */
export class PlatformChampionshipSettingsProfileService {
  constructor(private readonly deps: {
    pointsProfiles: Pick<PointsProfileRepository, 'findPlatform'>;
    championshipProfiles: Pick<ChampionshipProfileRepository, 'findAll'>;
  }) {}

  /** Every platform points profile, by code, with its places; never a league's own custom points. */
  listPointsProfiles(): Promise<PlatformPointsProfile[]> {
    return this.deps.pointsProfiles.findPlatform();
  }

  /** Every championship profile, by code. */
  listChampionshipProfiles(): Promise<ChampionshipProfile[]> {
    return this.deps.championshipProfiles.findAll();
  }
}

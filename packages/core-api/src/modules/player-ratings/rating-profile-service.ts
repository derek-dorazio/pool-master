/**
 * The rating profiles (#2028) as the root admin reads them. A migration seeds them, and nothing
 * changes one once made (#2364): a league selects a profile by id.
 */

import type { PlatformRatingProfileRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { PlatformRatingProfile } from '@poolmaster/shared/domain';
import { withSportLeagueCounts, type ProfileUse } from '../profiles/profile-use';

/** The root admin's read of the rating profiles. */
export class PlatformRatingProfileService {
  constructor(private readonly deps: {
    profiles: Pick<PlatformRatingProfileRepository, 'findAll'>;
    sportLeagues: Pick<SportLeagueRepository, 'countNamingRatingProfiles'>;
  }) {}

  /** Every profile, by code, each with how many sport leagues name it. */
  async list(): Promise<ProfileUse<PlatformRatingProfile>[]> {
    return withSportLeagueCounts(await this.deps.profiles.findAll(), (ids) => this.deps.sportLeagues.countNamingRatingProfiles(ids));
  }
}

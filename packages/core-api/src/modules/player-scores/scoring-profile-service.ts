/**
 * The scoring profiles (#2027) as the root admin reads them. A migration seeds them and nothing in
 * the app edits them, so the list is all there is.
 */

import type { PlatformScoringProfile, PlatformScoringProfileRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import { withSportLeagueCounts, type ProfileUse } from '../profiles/profile-use';

/** Reads the scoring profiles a migration seeds; nothing edits them. */
export class PlatformScoringProfileService {
  constructor(private readonly deps: {
    profiles: Pick<PlatformScoringProfileRepository, 'findAll'>;
    sportLeagues: Pick<SportLeagueRepository, 'countNamingScoringProfiles'>;
  }) {}

  /** Every profile, by code, each with its weights and how many sport leagues name it. */
  async list(): Promise<ProfileUse<PlatformScoringProfile>[]> {
    return withSportLeagueCounts(await this.deps.profiles.findAll(), (ids) => this.deps.sportLeagues.countNamingScoringProfiles(ids));
  }
}

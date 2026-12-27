/**
 * The lock profiles (#3077, #3080) as the root admin reads them. A migration seeds them, and nothing
 * edits one: a sport league picks a profile by id (`SportLeagueService.updateSportLeague`).
 */

import type { PlatformLockProfileRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { PlatformLockProfile } from '@poolmaster/shared/domain';
import { withSportLeagueCounts, type ProfileUse } from '../profiles/profile-use';

/** The root admin's read of the lock profiles. */
export class PlatformLockProfileService {
  constructor(private readonly deps: {
    profiles: Pick<PlatformLockProfileRepository, 'findAll'>;
    sportLeagues: Pick<SportLeagueRepository, 'countNamingLockProfiles'>;
  }) {}

  /** Every profile, by code, each with how many sport leagues name it. */
  async list(): Promise<ProfileUse<PlatformLockProfile>[]> {
    return withSportLeagueCounts(await this.deps.profiles.findAll(), (ids) => this.deps.sportLeagues.countNamingLockProfiles(ids));
  }
}

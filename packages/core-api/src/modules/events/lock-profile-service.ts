/**
 * The lock profiles (#3077, #3080) as the root admin reads them. A migration seeds them, and nothing
 * edits one: a sport league picks a profile by id (`SportLeagueService.updateSportLeague`).
 */

import type { PlatformLockProfileRepository, PlatformLockProfileSummary } from '@poolmaster/shared/db';

/** The root admin's read of the lock profiles. */
export class PlatformLockProfileService {
  constructor(private readonly deps: { profiles: Pick<PlatformLockProfileRepository, 'findAll'> }) {}

  /** Every profile, by code, each with how many sport leagues name it. */
  list(): Promise<PlatformLockProfileSummary[]> {
    return this.deps.profiles.findAll();
  }
}

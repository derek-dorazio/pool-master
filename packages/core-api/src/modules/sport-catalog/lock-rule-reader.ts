/**
 * What a sport league's locks are worked out by: its time zone, which the sport catalog holds, and
 * the numbers of the lock profile it names, which are the platform's.
 */
import type { PlatformLockProfileRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { LockProfile } from '@poolmaster/shared/domain';

/** What a sport league's locks are worked out by. */
export interface EventLockRule {
  /** The sport league's IANA time zone (never an office league's). */
  timeZone: string;
  profile: LockProfile;
}

export interface LockRuleReaderDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findLockSettings'>;
  lockProfiles: Pick<PlatformLockProfileRepository, 'findByIds'>;
}

export class LockRuleReader {
  constructor(private readonly deps: LockRuleReaderDeps) {}

  /**
   * One sport league's lock rule, in two reads. Throws when there is no such league. Called by: a
   * bracket write (`SportEventBracketService`), which works each new Game's lock out before its
   * insert (#3376).
   * Don't use for: the lock of a slot already stored (`EventLocksReader`).
   */
  async findRule(sportLeagueId: string): Promise<EventLockRule> {
    const league = await this.deps.sportLeagues.findLockSettings(sportLeagueId);
    const profile = league === null ? undefined : (await this.deps.lockProfiles.findByIds([league.platformLockProfileId])).get(league.platformLockProfileId);
    if (league === null || profile === undefined) throw new Error(`Sport league ${sportLeagueId} has no lock rule.`);
    return { timeZone: league.timeZone, profile };
  }
}

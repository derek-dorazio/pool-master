import type { PlatformLockProfile } from '@poolmaster/shared/domain';
import { LockRuleReader } from '../../../packages/core-api/src/modules/sport-catalog/lock-rule-reader';

const PROFILE: PlatformLockProfile = { id: 'five', code: 'FIVE', description: 'Five minutes before.', leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720 };

function readerOver(profiles: PlatformLockProfile[]) {
  const sportLeagues = { findLockSettings: async (id: string) => (id === 'nfl' ? { timeZone: 'America/New_York', platformLockProfileId: 'five' } : null) };
  const lockProfiles = { findByIds: async () => new Map(profiles.map((profile) => [profile.id, profile])) };
  return new LockRuleReader({ sportLeagues, lockProfiles });
}

describe('LockRuleReader', () => {
  it('answers a sport league\'s time zone with the numbers of the lock profile it names', async () => {
    await expect(readerOver([PROFILE]).findRule('nfl')).resolves.toEqual({ timeZone: 'America/New_York', profile: PROFILE });
  });

  it('refuses to answer one league\'s rule when there is no such league or its profile was not read, so nothing locks by a made-up rule', async () => {
    await expect(readerOver([PROFILE]).findRule('gone')).rejects.toThrow('Sport league gone has no lock rule.');
    await expect(readerOver([]).findRule('nfl')).rejects.toThrow('Sport league nfl has no lock rule.');
  });
});

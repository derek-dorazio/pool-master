import type { PlatformLockProfile } from '@poolmaster/shared/domain';
import { PlatformLockProfileService } from '../../../packages/core-api/src/modules/events/lock-profile-service';

describe('PlatformLockProfileService.list', () => {
  it('answers every lock profile in its repository\'s order, each with how many sport leagues name it (0 when none does), in one read of each', async () => {
    const profiles: PlatformLockProfile[] = [
      { id: 'profile-early', code: 'EARLY_START', description: 'Locks an hour before a timed start.', leadMinutes: 60, fallbackDaysBefore: 1, fallbackMinuteOfDay: 720 },
      { id: 'profile-standard', code: 'STANDARD', description: 'Locks five minutes before a timed start.', leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720 },
    ];
    const findAll = jest.fn(async () => profiles);

    const countNamingLockProfiles = jest.fn(async () => new Map([['profile-standard', 12]]));

    await expect(new PlatformLockProfileService({ profiles: { findAll }, sportLeagues: { countNamingLockProfiles } }).list())
      .resolves.toEqual([{ profile: profiles[0], sportLeagueCount: 0 }, { profile: profiles[1], sportLeagueCount: 12 }]);
    expect(countNamingLockProfiles.mock.calls).toEqual([[['profile-early', 'profile-standard']]]);
    expect(findAll).toHaveBeenCalledTimes(1);
  });
});

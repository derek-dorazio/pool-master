import type { PlatformLockProfileSummary } from '@poolmaster/shared/db';
import { PlatformLockProfileService } from '../../../packages/core-api/src/modules/events/lock-profile-service';

describe('PlatformLockProfileService.list', () => {
  it('answers every lock profile as its repository reads them, by code and each with its sport league count, in one read', async () => {
    const profiles: PlatformLockProfileSummary[] = [
      { id: 'profile-early', code: 'EARLY_START', description: 'Locks an hour before a timed start.', leadMinutes: 60, fallbackDaysBefore: 1, fallbackMinuteOfDay: 720, sportLeagueCount: 0 },
      { id: 'profile-standard', code: 'STANDARD', description: 'Locks five minutes before a timed start.', leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720, sportLeagueCount: 12 },
    ];
    const findAll = jest.fn(async () => profiles);

    await expect(new PlatformLockProfileService({ profiles: { findAll } }).list()).resolves.toEqual(profiles);
    expect(findAll).toHaveBeenCalledTimes(1);
  });
});

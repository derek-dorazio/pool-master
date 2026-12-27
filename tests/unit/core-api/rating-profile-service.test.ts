/**
 * The rating profiles (#2028) as the root admin reads them. A migration seeds them and nothing
 * changes one (#2364), so listing is all the service does.
 */
import { expect } from '@jest/globals';
import type { PlatformRatingProfile } from '@poolmaster/shared/domain';
import { PlatformRatingProfileService } from '../../../packages/core-api/src/modules/player-ratings/rating-profile-service';

const STANDARD: PlatformRatingProfile = { id: 'standard', code: 'STANDARD', description: 'Latest four Games.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 };

describe('PlatformRatingProfileService', () => {
  it('lists every profile with how many sport leagues name it, asked by the profiles\' ids', async () => {
    const countNamingRatingProfiles = jest.fn(async (_ids: readonly string[]) => new Map([[STANDARD.id, 2]]));
    const service = new PlatformRatingProfileService({ profiles: { findAll: async () => [STANDARD] }, sportLeagues: { countNamingRatingProfiles } });

    await expect(service.list()).resolves.toEqual([{ profile: STANDARD, sportLeagueCount: 2 }]);
    expect(countNamingRatingProfiles.mock.calls).toEqual([[['standard']]]);
  });
});

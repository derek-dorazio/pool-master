/**
 * The rating profiles (#2028) as the root admin reads them. A migration seeds them and nothing
 * changes one (#2364), so listing is all the service does.
 */
import { expect } from '@jest/globals';
import type { PlatformRatingProfileRepository, PlatformRatingProfileSummary } from '@poolmaster/shared/db';
import { PlatformRatingProfileService } from '../../../packages/core-api/src/modules/player-ratings/rating-profile-service';

const STANDARD: PlatformRatingProfileSummary = { id: 'standard', code: 'STANDARD', description: 'Latest four Games.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100, sportLeagueCount: 2 };

const repository: PlatformRatingProfileRepository = {
  findAll: async () => [STANDARD],
  findById: async (id) => (id === STANDARD.id ? STANDARD : null),
  exists: async (id) => id === STANDARD.id,
};

describe('PlatformRatingProfileService', () => {
  it('lists every profile with how many sport leagues name it', async () => {
    await expect(new PlatformRatingProfileService({ profiles: repository }).list()).resolves.toEqual([STANDARD]);
  });
});

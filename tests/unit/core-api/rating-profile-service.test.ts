/**
 * The rating profiles (#2028) as the root admin edits them: numbers that can't be used together
 * are refused before anything is written, and an unknown profile answers 404.
 */
import { expect } from '@jest/globals';
import type { PlatformRatingProfileRepository, PlatformRatingProfileSummary } from '@poolmaster/shared/db';
import type { RatingProfileNumbers } from '@poolmaster/shared/domain';
import { PlatformRatingProfileService } from '../../../packages/core-api/src/modules/player-ratings/rating-profile-service';

const STANDARD: PlatformRatingProfileSummary = { id: 'standard', code: 'STANDARD', description: 'Latest four Games.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100, sportLeagueCount: 2 };

function profiles() {
  const updates: [string, RatingProfileNumbers][] = [];
  const repository: PlatformRatingProfileRepository = {
    findAll: async () => [STANDARD],
    findById: async (id) => (id === STANDARD.id ? STANDARD : null),
    exists: async (id) => id === STANDARD.id,
    updateNumbers: async (id, numbers) => {
      updates.push([id, numbers]);
      return id === STANDARD.id ? { ...STANDARD, ...numbers } : null;
    },
  };
  return { service: new PlatformRatingProfileService({ profiles: repository }), updates };
}

describe('PlatformRatingProfileService', () => {
  it('lists every profile with how many sport leagues name it', async () => {
    await expect(profiles().service.list()).resolves.toEqual([STANDARD]);
  });

  it('sets a profile\'s numbers and answers the profile as it now stands', async () => {
    const { service, updates } = profiles();

    await expect(service.updateNumbers('standard', { gamesCounted: 6, lowestDropped: 2, baselineFillPercent: 80 }))
      .resolves.toMatchObject({ code: 'STANDARD', gamesCounted: 6, lowestDropped: 2, baselineFillPercent: 80 });
    expect(updates).toEqual([['standard', { gamesCounted: 6, lowestDropped: 2, baselineFillPercent: 80 }]]);
  });

  it('refuses dropping as many Games as it counts as 422 PLATFORM_RATING_PROFILE_INVALID, writing nothing', async () => {
    const { service, updates } = profiles();

    await expect(service.updateNumbers('standard', { gamesCounted: 3, lowestDropped: 3, baselineFillPercent: 100 }))
      .rejects.toMatchObject({ code: 'PLATFORM_RATING_PROFILE_INVALID', statusCode: 422 });
    expect(updates).toEqual([]);
  });

  it('answers 404 PLATFORM_RATING_PROFILE_NOT_FOUND for a profile that does not exist', async () => {
    await expect(profiles().service.updateNumbers('missing', { gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 }))
      .rejects.toMatchObject({ code: 'PLATFORM_RATING_PROFILE_NOT_FOUND', statusCode: 404 });
  });
});

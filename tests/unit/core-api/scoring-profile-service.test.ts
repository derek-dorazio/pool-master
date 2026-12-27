import { SportStat } from '@poolmaster/shared/domain';
import { PlatformScoringProfileListResponseSchema } from '@poolmaster/shared/dto';
import type { PlatformScoringProfile } from '@poolmaster/shared/db';
import { toPlatformScoringProfileDto } from '../../../packages/core-api/src/mappers/profiles.mapper';
import { PlatformScoringProfileService } from '../../../packages/core-api/src/modules/player-scores/scoring-profile-service';

const REDZONE: PlatformScoringProfile = {
  id: '6f7a2a52-8b1f-4c43-9a87-0d7d1c2a9e21',
  code: 'REDZONE',
  description: 'Touchdowns, receptions and yards.',
  weights: [{ stat: SportStat.PASSING_TOUCHDOWNS, points: 6, perUnits: 1 }, { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 10 }],
};

describe('the scoring profiles as the root admin reads them', () => {
  it('lists every profile the store holds, with its weights and league count', async () => {
    const service = new PlatformScoringProfileService({ profiles: { findAll: async () => [REDZONE] }, sportLeagues: { countNamingScoringProfiles: async (ids) => new Map(ids.map((id) => [id, 1])) } });

    await expect(service.list()).resolves.toEqual([{ profile: REDZONE, sportLeagueCount: 1 }]);
  });

  it('maps a profile to its DTO with each weight in order and its league count, as the DTO schema reads it', () => {
    const dto = toPlatformScoringProfileDto(REDZONE, 1);

    expect(dto).toEqual({
      id: REDZONE.id, code: 'REDZONE', description: 'Touchdowns, receptions and yards.',
      weights: [{ stat: 'PASSING_TOUCHDOWNS', points: 6, perUnits: 1 }, { stat: 'PASSING_YARDS', points: 1, perUnits: 10 }],
      sportLeagueCount: 1,
    });
    expect(PlatformScoringProfileListResponseSchema.parse({ platformScoringProfiles: [dto] })).toEqual({ platformScoringProfiles: [dto] });
  });
});

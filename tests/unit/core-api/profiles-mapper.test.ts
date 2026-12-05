/**
 * The tier and pricing profile mappers (#1844): every value, the league count and the dates; and
 * the platform points and championship profile mappers (#2483).
 */
import { expect } from '@jest/globals';
import { PlatformChampionshipProfileListResponseSchema, PlatformPointsProfileListResponseSchema, PlatformPricingProfileDtoSchema, PlatformRatingProfileListResponseSchema, PlatformScoringProfileListResponseSchema, PlatformTierProfileDtoSchema } from '@poolmaster/shared/dto';
import { ChampionshipCounting, FieldOrderBasis, PlatformTierProfileLastTier, PointsProfileKind, SportStat, TierProfileType } from '@poolmaster/shared/domain';
import { toPlatformChampionshipProfileDto, toPlatformPointsProfileDto, toPlatformPricingProfileDto, toPlatformRatingProfileDto, toPlatformScoringProfileDto, toPlatformTierProfileDto } from '../../../packages/core-api/src/mappers/profiles.mapper';

const CREATED = new Date('2026-11-18T10:00:00.000Z');
const UPDATED = new Date('2026-11-18T11:30:00.000Z');
const ODDS_FIRST = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];

describe('profile mappers', () => {
  it('maps a capped tier profile with its cap, league count and dates, as the DTO schema reads it', () => {
    const dto = toPlatformTierProfileDto({
      id: '6f7a2a52-8b1f-4c43-9a87-0d7d1c2a9e11', code: 'TIERS_6_OF_10_CAPPED', name: '6 tiers of 10, capped', description: 'A profile for this test.', sources: ODDS_FIRST, type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 10,
      lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 15, createdAt: CREATED, updatedAt: UPDATED,
    }, 3);

    expect(dto).toEqual({
      id: '6f7a2a52-8b1f-4c43-9a87-0d7d1c2a9e11', code: 'TIERS_6_OF_10_CAPPED', name: '6 tiers of 10, capped', description: 'A profile for this test.', sources: ['ODDS', 'SEED', 'RANKING'], type: 'EQUAL_GROUPS', tierCount: 6, tierSize: 10,
      lastTier: 'CAPPED', lastTierMax: 15, sportLeagueCount: 3,
      createdAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T11:30:00.000Z',
    });
    expect(PlatformTierProfileDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('maps a ranges tier profile with its sources and ranges and no equal-groups values, as the DTO schema reads it', () => {
    const ranges = [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }];
    const dto = toPlatformTierProfileDto({
      id: '6f7a2a52-8b1f-4c43-9a87-0d7d1c2a9e12', code: 'PLAYOFF_SEEDS_1_4_REST', name: 'Playoff seeds', description: 'A profile for this test.', type: TierProfileType.RANGES,
      sources: [FieldOrderBasis.SEED, FieldOrderBasis.ODDS], ranges, createdAt: CREATED, updatedAt: UPDATED,
    }, 1);

    expect(dto).toEqual({
      id: '6f7a2a52-8b1f-4c43-9a87-0d7d1c2a9e12', code: 'PLAYOFF_SEEDS_1_4_REST', name: 'Playoff seeds', description: 'A profile for this test.', type: 'RANGES',
      sources: ['SEED', 'ODDS'], ranges, sportLeagueCount: 1,
      createdAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T11:30:00.000Z',
    });
    expect(PlatformTierProfileDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('maps a pricing profile with its five values, league count and dates, as the DTO schema reads it', () => {
    const dto = toPlatformPricingProfileDto({
      id: '0b8f3d0e-21a4-4c55-8f0e-3f6b2b8c7d22', code: 'SMALL', name: 'Small', description: 'A profile for this test.', sources: ODDS_FIRST, salaryCap: 5000, unit: 10,
      topSharePercent: 24, floorSharePercent: 12, steepness: 4, createdAt: CREATED, updatedAt: UPDATED,
    }, 0);

    expect(dto).toEqual({
      id: '0b8f3d0e-21a4-4c55-8f0e-3f6b2b8c7d22', code: 'SMALL', name: 'Small', description: 'A profile for this test.', sources: ['ODDS', 'SEED', 'RANKING'], salaryCap: 5000, unit: 10,
      topSharePercent: 24, floorSharePercent: 12, steepness: 4, sportLeagueCount: 0,
      createdAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T11:30:00.000Z',
    });
    expect(PlatformPricingProfileDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('maps a rating profile with its numbers and league count, as the list response schema reads them', () => {
    const dto = toPlatformRatingProfileDto({
      id: '0b1c7e4e-2f4d-4a5b-9c1e-3f8a6d2b7c10', code: 'STANDARD', description: 'A profile for this test.', gamesCounted: 5, lowestDropped: 1, baselineFillPercent: 70, sportLeagueCount: 2,
    });

    expect(dto).toEqual({
      id: '0b1c7e4e-2f4d-4a5b-9c1e-3f8a6d2b7c10', code: 'STANDARD', description: 'A profile for this test.', gamesCounted: 5, lowestDropped: 1, baselineFillPercent: 70, sportLeagueCount: 2,
    });
    expect(PlatformRatingProfileListResponseSchema.safeParse({ platformRatingProfiles: [dto] }).success).toBe(true);
  });

  it('maps a platform points profile with its kind, places 1st first and points after the table, and a championship profile with its counting, as the list response schemas read them', () => {
    const points = toPlatformPointsProfileDto({
      id: '5d2e6a1c-1b3f-4c5d-8e7f-9a0b1c2d3e41', code: 'STANDARD', kind: PointsProfileKind.TABLE, pointsAfterTable: 5, ownerLeagueId: null, places: [{ place: 1, points: 100 }, { place: 2, points: 80 }],
    });
    const championship = toPlatformChampionshipProfileDto({ id: '5d2e6a1c-1b3f-4c5d-8e7f-9a0b1c2d3e42', code: 'CUP_CONTESTS', counting: ChampionshipCounting.CUP_CONTESTS });

    expect(points).toEqual({ id: '5d2e6a1c-1b3f-4c5d-8e7f-9a0b1c2d3e41', code: 'STANDARD', kind: 'TABLE', pointsAfterTable: 5, places: [{ place: 1, points: 100 }, { place: 2, points: 80 }] });
    expect(championship).toEqual({ id: '5d2e6a1c-1b3f-4c5d-8e7f-9a0b1c2d3e42', code: 'CUP_CONTESTS', counting: 'CUP_CONTESTS' });
    expect(PlatformPointsProfileListResponseSchema.safeParse({ platformPointsProfiles: [points] }).success).toBe(true);
    expect(PlatformChampionshipProfileListResponseSchema.safeParse({ platformChampionshipProfiles: [championship] }).success).toBe(true);
  });

  it('maps a scoring profile with each stat weight in its order and its league count, as the list response schema reads them', () => {
    const dto = toPlatformScoringProfileDto({
      id: '5d2e6a1c-1b3f-4c5d-8e7f-9a0b1c2d3e43', code: 'REDZONE', description: 'A profile for this test.', sportLeagueCount: 1,
      weights: [{ stat: SportStat.RECEPTIONS, points: 1, perUnits: 1 }, { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 10 }],
    });

    expect(dto.weights).toEqual([{ stat: 'RECEPTIONS', points: 1, perUnits: 1 }, { stat: 'PASSING_YARDS', points: 1, perUnits: 10 }]);
    expect(PlatformScoringProfileListResponseSchema.safeParse({ platformScoringProfiles: [dto] }).success).toBe(true);
  });
});

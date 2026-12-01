/**
 * Tier, pricing (#1844), scoring (#2027) and rating (#2028) profile mapper: a profile, with how many sport leagues name it.
 */
import type { PlatformRatingProfileSummary, PlatformScoringProfileSummary } from '@poolmaster/shared/db';
import type { PlatformPricingProfileDto, PlatformRatingProfileDto, PlatformRatingProfileNumberRangesDto, PlatformScoringProfileDto, PlatformTierProfileDto } from '@poolmaster/shared/dto';
import {
  RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE,
  RATING_PROFILE_GAMES_COUNTED_RANGE,
  RATING_PROFILE_LOWEST_DROPPED_RANGE,
  TierProfileType,
  type PlatformPricingProfile,
  type PlatformTierProfile,
} from '@poolmaster/shared/domain';

export function toPlatformTierProfileDto(profile: PlatformTierProfile, sportLeagueCount: number): PlatformTierProfileDto {
  const saved = {
    id: profile.id,
    code: profile.code,
    name: profile.name,
    description: profile.description,
    sources: [...profile.sources],
    sportLeagueCount,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
  return profile.type === TierProfileType.RANGES
    ? { ...saved, type: TierProfileType.RANGES, ranges: profile.ranges.map(({ tierNumber, fromValue, toValue }) => ({ tierNumber, fromValue, toValue })) }
    : {
      ...saved,
      type: TierProfileType.EQUAL_GROUPS,
      tierCount: profile.tierCount,
      tierSize: profile.tierSize,
      lastTier: profile.lastTier,
      lastTierMax: profile.lastTierMax,
    };
}

export function toPlatformPricingProfileDto(profile: PlatformPricingProfile, sportLeagueCount: number): PlatformPricingProfileDto {
  return {
    id: profile.id,
    code: profile.code,
    name: profile.name,
    description: profile.description,
    salaryCap: profile.salaryCap,
    unit: profile.unit,
    topSharePercent: profile.topSharePercent,
    floorSharePercent: profile.floorSharePercent,
    steepness: profile.steepness,
    sources: [...profile.sources],
    sportLeagueCount,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export function toPlatformScoringProfileDto(profile: PlatformScoringProfileSummary): PlatformScoringProfileDto {
  return {
    id: profile.id,
    code: profile.code,
    description: profile.description,
    weights: profile.weights.map(({ stat, points, perUnits }) => ({ stat, points, perUnits })),
    sportLeagueCount: profile.sportLeagueCount,
  };
}

export function toPlatformRatingProfileDto(profile: PlatformRatingProfileSummary): PlatformRatingProfileDto {
  return {
    id: profile.id,
    code: profile.code,
    description: profile.description,
    gamesCounted: profile.gamesCounted,
    lowestDropped: profile.lowestDropped,
    baselineFillPercent: profile.baselineFillPercent,
    sportLeagueCount: profile.sportLeagueCount,
  };
}

/** The ranges the rating profile numbers are held to, as the edit form reads them. */
export function toPlatformRatingProfileNumberRangesDto(): PlatformRatingProfileNumberRangesDto {
  return {
    gamesCounted: { ...RATING_PROFILE_GAMES_COUNTED_RANGE },
    lowestDropped: { ...RATING_PROFILE_LOWEST_DROPPED_RANGE },
    baselineFillPercent: { ...RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE },
  };
}

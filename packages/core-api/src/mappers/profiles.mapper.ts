/**
 * Tier, pricing (#1844) and scoring (#2027) profile mapper: a profile, with how many sport leagues name it.
 */
import type { PlatformScoringProfileSummary } from '@poolmaster/shared/db';
import type { PlatformPricingProfileDto, PlatformScoringProfileDto, PlatformTierProfileDto } from '@poolmaster/shared/dto';
import { TierProfileType, type PlatformPricingProfile, type PlatformTierProfile } from '@poolmaster/shared/domain';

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

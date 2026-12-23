/**
 * Tier, pricing (#1844), scoring (#2027) and rating (#2028) profile mapper: a profile, with how many sport leagues name it.
 * Also the platform points and championship profiles (#2483).
 */
import type { PlatformLockProfileSummary, PlatformRatingProfileSummary, PlatformScoringProfileSummary } from '@poolmaster/shared/db';
import type { PlatformChampionshipProfileDto, PlatformLockProfileDto, PlatformPointsProfileDto, PlatformPricingProfileDto, PlatformRatingProfileDto, PlatformScoringProfileDto, PlatformTierProfileDto } from '@poolmaster/shared/dto';
import {
  TierProfileType,
  type ChampionshipProfile,
  type PlatformPointsProfile,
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

export function toPlatformPointsProfileDto(profile: PlatformPointsProfile): PlatformPointsProfileDto {
  return {
    id: profile.id,
    code: profile.code,
    kind: profile.kind,
    pointsAfterTable: profile.pointsAfterTable,
    places: profile.places.map(({ place, points }) => ({ place, points })),
  };
}

export function toPlatformChampionshipProfileDto(profile: ChampionshipProfile): PlatformChampionshipProfileDto {
  return { id: profile.id, code: profile.code, counting: profile.counting };
}

/** A lock profile (#3080) for the root admin's list. */
export function toPlatformLockProfileDto(profile: PlatformLockProfileSummary): PlatformLockProfileDto {
  return {
    id: profile.id,
    code: profile.code,
    description: profile.description,
    leadMinutes: profile.leadMinutes,
    fallbackDaysBefore: profile.fallbackDaysBefore,
    fallbackMinuteOfDay: profile.fallbackMinuteOfDay,
    sportLeagueCount: profile.sportLeagueCount,
  };
}

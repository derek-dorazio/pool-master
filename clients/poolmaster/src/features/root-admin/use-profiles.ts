import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  listPlatformChampionshipProfilesOptions,
  listPlatformPointsProfilesOptions,
  listPlatformPricingProfilesOptions,
  listPlatformPricingProfilesQueryKey,
  listPlatformRatingProfilesOptions,
  listPlatformScoringProfilesOptions,
  listPlatformTierProfilesOptions,
  listPlatformTierProfilesQueryKey,
  type ListPlatformChampionshipProfilesResponse,
  type ListPlatformPointsProfilesResponse,
  type ListPlatformPricingProfilesResponse,
  type ListPlatformScoringProfilesResponse,
  type ListPlatformTierProfilesResponse,
} from '@/lib/api';

/** The tier profiles: what a tier profile's save or delete, or a sport league naming one, makes stale. */
export function tierProfileReads(): QueryKey[] {
  return [listPlatformTierProfilesQueryKey()];
}

/** The pricing profiles: what a pricing profile's save or delete, or a sport league naming one, makes stale. */
export function pricingProfileReads(): QueryKey[] {
  return [listPlatformPricingProfilesQueryKey()];
}

/** The platform's tier profiles (#1844), by name: what a sport league can name. */
export function usePlatformTierProfilesQuery() {
  return useQuery({
    ...listPlatformTierProfilesOptions(),
    select: (answer: ListPlatformTierProfilesResponse) => answer.platformTierProfiles,
    retry: false,
  });
}

/** The platform's pricing profiles (#1844), by name: what a sport league can name and the price dialog offers. */
export function usePlatformPricingProfilesQuery() {
  return useQuery({
    ...listPlatformPricingProfilesOptions(),
    select: (answer: ListPlatformPricingProfilesResponse) => answer.platformPricingProfiles,
    retry: false,
  });
}

/** The platform's scoring profiles (#2027), by code: what a sport league can score its players by. */
export function usePlatformScoringProfilesQuery() {
  return useQuery({
    ...listPlatformScoringProfilesOptions(),
    select: (answer: ListPlatformScoringProfilesResponse) => answer.platformScoringProfiles,
    retry: false,
  });
}

/** The platform's rating profiles (#2028), by code. */
export function usePlatformRatingProfilesQuery() {
  return useQuery({ ...listPlatformRatingProfilesOptions(), retry: false });
}

/** The platform's points profiles (#2483), by code: what a league's championship settings pick from. */
export function usePlatformPointsProfilesQuery() {
  return useQuery({
    ...listPlatformPointsProfilesOptions(),
    select: (answer: ListPlatformPointsProfilesResponse) => answer.platformPointsProfiles,
    retry: false,
  });
}

/** The platform's championship profiles (#2483), by code. */
export function usePlatformChampionshipProfilesQuery() {
  return useQuery({
    ...listPlatformChampionshipProfilesOptions(),
    select: (answer: ListPlatformChampionshipProfilesResponse) => answer.platformChampionshipProfiles,
    retry: false,
  });
}

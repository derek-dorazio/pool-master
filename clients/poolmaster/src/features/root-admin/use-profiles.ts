import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  listPlatformChampionshipProfilesOptions,
  listPlatformPointsProfilesOptions,
  listPlatformRatingProfilesOptions,
  listPlatformScoringProfilesOptions,
  listPlatformTierProfilesOptions,
  listPlatformTierProfilesQueryKey,
  listPricingProfilesOptions,
  type ListPlatformChampionshipProfilesResponse,
  type ListPlatformPointsProfilesResponse,
  type ListPlatformScoringProfilesResponse,
  type ListPlatformTierProfilesResponse,
  type ListPricingProfilesResponse,
} from '@/lib/api';

/** The tier profiles: what a tier profile's save or delete, or a sport league naming one, makes stale. */
export function tierProfileReads(): QueryKey[] {
  return [listPlatformTierProfilesQueryKey()];
}

/** The platform's tier profiles (#1844), by name: what a sport league can name. */
export function usePlatformTierProfilesQuery() {
  return useQuery({
    ...listPlatformTierProfilesOptions(),
    select: (answer: ListPlatformTierProfilesResponse) => answer.platformTierProfiles,
    retry: false,
  });
}

/** The pricing profiles (#4427), the default first: what a sport league can name. */
export function usePricingProfilesQuery() {
  return useQuery({
    ...listPricingProfilesOptions(),
    select: (answer: ListPricingProfilesResponse) => answer.pricingProfiles,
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

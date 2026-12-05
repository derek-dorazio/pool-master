import { useQuery } from '@tanstack/react-query';
import {
  listPlatformChampionshipProfiles,
  listPlatformPointsProfiles,
  listPlatformPricingProfiles,
  listPlatformRatingProfiles,
  listPlatformScoringProfiles,
  listPlatformTierProfiles,
  type PlatformChampionshipProfileDto,
  type PlatformPointsProfileDto,
  type PlatformPricingProfileDto,
  type PlatformRatingProfileListResponse,
  type PlatformScoringProfileDto,
  type PlatformTierProfileDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** The platform's tier profiles (#1844), by name: what a sport league can name. */
export function usePlatformTierProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformTierProfiles,
    queryFn: async (): Promise<PlatformTierProfileDto[]> => {
      const response = await listPlatformTierProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Tier profiles response is missing data.');
      }
      return response.data.platformTierProfiles;
    },
    retry: false,
  });
}

/** The platform's pricing profiles (#1844), by name: what a sport league can name and the price dialog offers. */
export function usePlatformPricingProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformPricingProfiles,
    queryFn: async (): Promise<PlatformPricingProfileDto[]> => {
      const response = await listPlatformPricingProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Pricing profiles response is missing data.');
      }
      return response.data.platformPricingProfiles;
    },
    retry: false,
  });
}

/** The platform's scoring profiles (#2027), by code: what a sport league can score its players by. */
export function usePlatformScoringProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformScoringProfiles,
    queryFn: async (): Promise<PlatformScoringProfileDto[]> => {
      const response = await listPlatformScoringProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Scoring profiles response is missing data.');
      }
      return response.data.platformScoringProfiles;
    },
    retry: false,
  });
}

/** The platform's rating profiles (#2028), by code. */
export function usePlatformRatingProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformRatingProfiles,
    queryFn: async (): Promise<PlatformRatingProfileListResponse> => {
      const response = await listPlatformRatingProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Rating profiles response is missing data.');
      }
      return response.data;
    },
    retry: false,
  });
}

/** The platform's points profiles (#2483), by code: what a league's championship settings pick from. */
export function usePlatformPointsProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformPointsProfiles,
    queryFn: async (): Promise<PlatformPointsProfileDto[]> => {
      const response = await listPlatformPointsProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Points profiles response is missing data.');
      }
      return response.data.platformPointsProfiles;
    },
    retry: false,
  });
}

/** The platform's championship profiles (#2483), by code. */
export function usePlatformChampionshipProfilesQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformChampionshipProfiles,
    queryFn: async (): Promise<PlatformChampionshipProfileDto[]> => {
      const response = await listPlatformChampionshipProfiles();
      if (!response.data) {
        throwApiError(response.error, 'Championship profiles response is missing data.');
      }
      return response.data.platformChampionshipProfiles;
    },
    retry: false,
  });
}

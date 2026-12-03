import { useQuery } from '@tanstack/react-query';
import { listSportLeagues, type SportLeagueListResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** Every sport league, and each sport's offered contest types: one read, shared by both hooks below. */
function sportLeagueListQuery<Selected>(select: (response: SportLeagueListResponse) => Selected) {
  return {
    queryKey: QueryKeys.sportLeagues.list(),
    queryFn: async (): Promise<SportLeagueListResponse> => {
      const response = await listSportLeagues();
      if (!response.data?.sportLeagues) {
        throwApiError(response.error, 'Sport league list response is missing data.');
      }
      return response.data;
    },
    select,
    retry: false,
  };
}

/**
 * Every sport league, of every sport: how the contest types pages name the NFL or the PGA TOUR.
 * Anyone may read them, signed in or not, as the contest templates.
 */
export function useSportLeaguesQuery() {
  return useQuery(sportLeagueListQuery((response) => response.sportLeagues));
}

/**
 * Each sport with the contest types its active sport leagues offer, in the order screens list
 * them (#2020): the API's answer, from the same read as the sport leagues.
 */
export function useSportContestTypesQuery() {
  return useQuery(sportLeagueListQuery((response) => response.sports));
}

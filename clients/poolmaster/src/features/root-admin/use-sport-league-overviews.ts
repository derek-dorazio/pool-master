import { useQuery } from '@tanstack/react-query';
import { listSportLeagueOverviews } from '@/lib/api';
import type { SportLeagueOverviewDto } from '@/lib/api';
import { sportLeagueQueryOptions } from '@/features/contests/use-bracket-round-label';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * Every sport league's overview row for the Sports page (#1847): health, issues, season, next
 * event and event count, grouped by sport. All of them,
 * never paged.
 */
export function useSportLeagueOverviewsQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.overviews,
    queryFn: async (): Promise<SportLeagueOverviewDto[]> => {
      const response = await listSportLeagueOverviews();
      if (!response.data?.sportLeagues) {
        throwApiError(response.error, 'Sport league overview response is missing data.');
      }
      return response.data.sportLeagues;
    },
    retry: false,
  });
}

/** One sport league, for its settings dialog; waits while no league is open. */
export function useSportLeagueQuery(sportLeagueId: string | null) {
  // The one read of a sport league, under the key the contest pages use too (#3136).
  return useQuery(sportLeagueQueryOptions(sportLeagueId ?? ''));
}

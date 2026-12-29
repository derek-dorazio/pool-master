import { useQuery, type QueryKey } from '@tanstack/react-query';
import { listSportLeagueOverviewsOptions, listSportLeagueOverviewsQueryKey, type ListSportLeagueOverviewsResponse } from '@/lib/api';

/** The Sports page's overview rows: what a change to any sport league, event or finding makes stale. */
export function sportLeagueOverviewReads(): QueryKey[] {
  return [listSportLeagueOverviewsQueryKey()];
}

/**
 * Every sport league's overview row for the Sports page (#1847): health, issues, season, next
 * event and event count, grouped by sport. All of them,
 * never paged.
 */
export function useSportLeagueOverviewsQuery() {
  return useQuery({
    ...listSportLeagueOverviewsOptions(),
    select: (answer: ListSportLeagueOverviewsResponse) => answer.sportLeagues,
    retry: false,
  });
}

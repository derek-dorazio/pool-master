import { useQuery } from '@tanstack/react-query';
import { getLeagueFavoriteSportLeagues, type LeagueFavoriteSportLeaguesResponse } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/**
 * A league's favorite sport leagues (#2709), in the platform's sport league order, and its
 * preferred sport: the sport of the first favorite, which Create contest opens on. The API owns
 * both; commissioners only, so pass `enabled: false` for anyone else.
 */
export function useLeagueFavoriteSportLeaguesQuery(leagueId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: QueryKeys.leagues.favoriteSportLeagues(leagueId),
    queryFn: async (): Promise<LeagueFavoriteSportLeaguesResponse> => {
      const response = await getLeagueFavoriteSportLeagues({ path: { id: leagueId } });
      return response.data;
    },
    enabled: Boolean(leagueId) && (options.enabled ?? true),
    retry: false,
  });
}

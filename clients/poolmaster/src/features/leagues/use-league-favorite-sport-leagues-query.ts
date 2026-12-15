import { useQuery } from '@tanstack/react-query';
import { getLeagueFavoriteSportLeaguesOptions, getLeagueFavoriteSportLeaguesQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's favorite sport leagues read: what saving the favorites makes stale. */
export function favoriteSportLeagueReads(leagueId: string) {
  return [readsOf(getLeagueFavoriteSportLeaguesQueryKey, { path: { id: leagueId } })];
}

/**
 * A league's favorite sport leagues (#2709), in the platform's sport league order, and its
 * preferred sport: the sport of the first favorite, which Create contest opens on. The API owns
 * both; commissioners only, so pass `enabled: false` for anyone else.
 */
export function useLeagueFavoriteSportLeaguesQuery(leagueId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    ...readWhenKnown(getLeagueFavoriteSportLeaguesOptions, leagueId ? { path: { id: leagueId } } : null),
    enabled: options.enabled ?? true,
    retry: false,
  });
}

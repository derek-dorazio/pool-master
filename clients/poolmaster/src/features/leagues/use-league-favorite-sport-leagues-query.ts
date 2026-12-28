import { useQuery } from '@tanstack/react-query';
import { getLeagueFavoriteSportLeaguesOptions, getLeagueFavoriteSportLeaguesQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's favorite sport leagues read: what saving the favorites makes stale. */
export function favoriteSportLeagueReads(leagueId: string) {
  return [readsOf(getLeagueFavoriteSportLeaguesQueryKey, { path: { id: leagueId } })];
}

/**
 * A league's favorite sport leagues (#2709), in the platform's sport league order, for its settings
 * and the favorites form. Commissioners only, so pass `enabled: false` for anyone else. Create
 * contest's menu has its own read (`useCreateContestMenuQuery`).
 */
export function useLeagueFavoriteSportLeaguesQuery(leagueId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    ...readWhenKnown(getLeagueFavoriteSportLeaguesOptions, leagueId ? { path: { id: leagueId } } : null),
    enabled: options.enabled ?? true,
    retry: false,
  });
}

import { useQuery } from '@tanstack/react-query';
import { getLeagueSettingsOptions, getLeagueSettingsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** The League settings read: what saving the favorites makes stale. */
export function leagueSettingsReads(leagueId: string) {
  return [readsOf(getLeagueSettingsQueryKey, { path: { id: leagueId } })];
}

/**
 * What the League settings pages show beyond the league itself (#4390): its commissioners by name,
 * in the order they joined, and its favorite sport leagues, in the platform's order. Commissioners
 * only, so pass `enabled: false` for anyone else. Create contest's menu has its own read
 * (`useCreateContestMenuQuery`).
 */
export function useLeagueSettingsQuery(leagueId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    ...readWhenKnown(getLeagueSettingsOptions, leagueId ? { path: { id: leagueId } } : null),
    enabled: options.enabled ?? true,
    retry: false,
  });
}

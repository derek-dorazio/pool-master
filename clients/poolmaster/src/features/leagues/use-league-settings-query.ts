import { queryOptions, useQuery } from '@tanstack/react-query';
import { getLeagueSettingsOptions, getLeagueSettingsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** The League settings read: what saving the favorites, or activating or inactivating the league, makes stale. */
export function leagueSettingsReads(leagueId: string) {
  return [readsOf(getLeagueSettingsQueryKey, { path: { id: leagueId } })];
}

/** The same read as a section waits on it (`SectionCard` with `reads`). */
export function leagueSettingsQueryOptions(leagueId: string) {
  return queryOptions({
    ...readWhenKnown(getLeagueSettingsOptions, leagueId ? { path: { id: leagueId } } : null),
    retry: false,
  });
}

/**
 * What the League settings pages show beyond the league itself (#4390): its commissioners by name,
 * in the order they joined, its favorite sport leagues, in the platform's order, and why it cannot be deleted. Commissioners
 * only, so pass `enabled: false` for anyone else. Create contest's menu has its own read
 * (`createContestMenuQueryOptions`).
 */
export function useLeagueSettingsQuery(leagueId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    ...leagueSettingsQueryOptions(leagueId),
    enabled: options.enabled ?? true,
  });
}

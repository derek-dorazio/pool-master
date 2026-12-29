import { useQuery, type QueryKey } from '@tanstack/react-query';
import { getSportLeagueSettingsOptions, getSportLeagueSettingsQueryKey, type GetSportLeagueSettingsResponse } from '@/lib/api';

/** One sport league's settings read: what a write to that league makes stale. */
export function sportLeagueSettingsReads(sportLeagueId: string): QueryKey[] {
  return [getSportLeagueSettingsQueryKey({ path: { sportLeagueId } })];
}

/** One sport league's settings, for its settings dialog. */
export function useSportLeagueSettingsQuery(sportLeagueId: string) {
  return useQuery({
    ...getSportLeagueSettingsOptions({ path: { sportLeagueId } }),
    select: (answer: GetSportLeagueSettingsResponse) => answer.sportLeague,
    retry: false,
    // A league's reference data changes only when an admin edits it.
    staleTime: 5 * 60_000,
  });
}

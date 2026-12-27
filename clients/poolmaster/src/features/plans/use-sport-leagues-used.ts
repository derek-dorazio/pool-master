import { useQuery } from '@tanstack/react-query';
import { listSportLeaguesUsedOptions, listSportLeaguesUsedQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** Every year's sports-leagues-used read of one league: what a new contest in it makes stale. */
export function sportLeaguesUsedReads(leagueId: string) {
  return [readsOf(listSportLeaguesUsedQueryKey, { path: { id: leagueId } })];
}

/**
 * One championship year's sports leagues used, and which of the `offered` sports leagues the API
 * says a new contest that year would put over the plan's cap, as a query: for a caller that needs
 * its loading and error. Waits while the year is not known (null).
 */
function sportLeaguesUsedQuery(leagueId: string | undefined, championshipYear: number | null, offered: readonly string[]) {
  return {
    ...readWhenKnown(listSportLeaguesUsedOptions, leagueId && championshipYear !== null
      ? { path: { id: leagueId }, query: { championshipYear, sportLeagueIds: [...offered] } }
      : null),
    retry: false,
  };
}

/** One championship year's sports leagues used, read only while `enabled` (a capped plan). */
export function useSportLeaguesUsedQuery(leagueId: string | undefined, championshipYear: number | null, offered: readonly string[], enabled: boolean) {
  return useQuery({ ...sportLeaguesUsedQuery(leagueId, championshipYear, offered), enabled: enabled && Boolean(leagueId) });
}

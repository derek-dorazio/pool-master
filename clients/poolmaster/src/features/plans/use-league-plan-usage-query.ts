import { useQuery } from '@tanstack/react-query';
import { getLeaguePlanUsageOptions, getLeaguePlanUsageQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** A league's plan usage read: what a move to another plan makes stale. */
export function leaguePlanUsageReads(leagueId: string) {
  return [readsOf(getLeaguePlanUsageQueryKey, { path: { id: leagueId } })];
}

/**
 * What the league uses of its plan's caps now (#972): this year's sports leagues, and every
 * contest still taking entries with its entries, drafts included. Commissioners only.
 */
export function useLeaguePlanUsageQuery(leagueId: string) {
  return useQuery({
    ...getLeaguePlanUsageOptions({ path: { id: leagueId } }),
    retry: false,
  });
}

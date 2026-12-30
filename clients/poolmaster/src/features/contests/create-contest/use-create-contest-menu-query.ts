import { useQuery } from '@tanstack/react-query';
import { getCreateContestMenuOptions, getCreateContestMenuQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's Create contest menu read: what a new or deleted contest (its used marks and count) or new favorites ("Your leagues") make stale. */
export function createContestMenuReads(leagueId: string) {
  return [readsOf(getCreateContestMenuQueryKey, { path: { id: leagueId } })];
}

/** Every league's Create contest menu read, for a write that names its contest alone (the delete). */
export function createContestMenuReadsOfEveryLeague() {
  return [readsOf(getCreateContestMenuQueryKey)];
}

/**
 * Create contest's side menu for a league (#3960), as the API decides it: every sport and active
 * sport league in order with the league's used marks, its "Your leagues" group, the league the page
 * opens on, and each open year's sports leagues used. The page shows it as given.
 */
export function useCreateContestMenuQuery(leagueId: string | undefined) {
  return useQuery({
    ...readWhenKnown(getCreateContestMenuOptions, leagueId ? { path: { id: leagueId } } : null),
    retry: false,
  });
}

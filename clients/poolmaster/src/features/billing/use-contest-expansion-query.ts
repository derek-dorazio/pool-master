import { useQuery } from '@tanstack/react-query';
import { getContestExpansionOptions, getContestExpansionQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** The contest's expansion read: what an expansion makes stale (#987). */
export function contestExpansionReads(leagueId: string, contestId: string) {
  return [readsOf(getContestExpansionQueryKey, { path: { id: leagueId, contestId } })];
}

/** A contest's entry cap and the expansions it can take (#987). Commissioners and root admins only. */
export function useContestExpansionQuery(leagueId: string | undefined, contestId: string) {
  return useQuery({
    ...readWhenKnown(getContestExpansionOptions, leagueId && contestId ? { path: { id: leagueId, contestId } } : null),
    retry: false,
  });
}

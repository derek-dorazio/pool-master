import { useQuery } from '@tanstack/react-query';
import { getContestConfigurationOptions, getContestConfigurationQueryKey, type ContestManagementResponse } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A contest's Commissioner tools read: what a write to the contest's setup makes stale. */
export function managedContestReads(contestId: string) {
  return [readsOf(getContestConfigurationQueryKey, { path: { contestId } })];
}

/**
 * A contest as Commissioner tools reads it: its status, configuration and the tiers it takes
 * from its event. Only commissioners can read it, and only in its own league: the API answers
 * another league's contest as not found.
 */
export function managedContestQueryOptions(leagueId: string | undefined, contestId: string) {
  return {
    ...readWhenKnown(getContestConfigurationOptions, leagueId && contestId ? { path: { id: leagueId, contestId } } : null),
    select: (answer: ContestManagementResponse) => answer.contest,
    retry: false,
  };
}

/** The managed contest, for a page that is not on a shared page frame yet. */
export function useManagedContestQuery(leagueId: string | undefined, contestId: string) {
  return useQuery(managedContestQueryOptions(leagueId, contestId));
}

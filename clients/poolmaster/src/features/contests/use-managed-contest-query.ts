import { useQuery } from '@tanstack/react-query';
import { getContestConfigurationOptions, getContestConfigurationQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A contest's Commissioner tools read: what a write to the contest's setup makes stale. */
export function managedContestReads(contestId: string) {
  return [readsOf(getContestConfigurationQueryKey, { path: { contestId } })];
}

/**
 * A contest as Commissioner tools reads it: its status, configuration and the tiers it takes
 * from its event. Only commissioners can read it.
 */
export function useManagedContestQuery(leagueId: string | undefined, contestId: string) {
  return useQuery({
    ...readWhenKnown(getContestConfigurationOptions, leagueId && contestId ? { path: { id: leagueId, contestId } } : null),
    select: (answer) => answer.contest,
    retry: false,
  });
}

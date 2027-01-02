import { getContestConfigurationOptions, getContestConfigurationQueryKey, type ContestManagementResponse } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** A contest's Commissioner tools read: what a write to the contest's setup makes stale. */
export function managedContestReads(contestId: string) {
  return [readsOf(getContestConfigurationQueryKey, { path: { contestId } })];
}

/**
 * A contest as Commissioner tools reads it: its status, configuration and the tiers it takes
 * from its event. Only commissioners can read it, and only in its own league: the API answers
 * another league's contest as not found.
 */
export function managedContestQueryOptions(leagueId: string, contestId: string) {
  return {
    ...getContestConfigurationOptions({ path: { id: leagueId, contestId } }),
    select: (answer: ContestManagementResponse) => answer.contest,
    retry: false,
  };
}

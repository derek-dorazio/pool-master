import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { ContestStatus } from '@poolmaster/contract';

/**
 * Call from a contest read with the status it had and the one it just read (#362). When they
 * differ, the reads that depend on it are read again once, straight away: the
 * leaderboard or picks would otherwise wait for their own next check to start at go-live, and at
 * settlement might not read the final standings.
 */
export function refreshOnContestStatusChange(
  queryClient: QueryClient,
  previousStatus: ContestStatus | undefined,
  nextStatus: ContestStatus,
  dependentReads: readonly QueryKey[],
) {
  if (previousStatus && previousStatus !== nextStatus) {
    for (const queryKey of dependentReads) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }
}

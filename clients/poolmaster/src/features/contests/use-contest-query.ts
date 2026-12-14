import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ContestStatus } from '@poolmaster/shared/domain';
import { getContestOptions, getContestQueryKey, type ContestDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { contestRefetchInterval, refreshOnContestStatusChange } from './contest-status';

/** One contest's read: what a write that changes the contest, its entry counts or the viewer's entries makes stale. */
export function contestReads(contestId: string) {
  return [readsOf(getContestQueryKey, { path: { contestId } })];
}

/** One contest by id (#1161), as the single-contest read returns it. */
export function useContestQuery(contestId: string) {
  return useQuery({
    ...getContestOptions({ path: { contestId } }),
    select: (answer) => answer.contest,
    enabled: Boolean(contestId),
    retry: false,
  });
}

/**
 * One contest by id, read again until it is final (#362), for a page that shows a live read
 * under it. When the contest's status changes, `dependentReads` names that read, which is then
 * read again at once: its own poll starts at go-live and reads the final standings at settlement.
 */
export function useLiveContestQuery(contestId: string, dependentReads: (contest: ContestDto) => readonly QueryKey[]) {
  const queryClient = useQueryClient();
  const query = useQuery({
    ...getContestOptions({ path: { contestId } }),
    select: (answer) => answer.contest,
    enabled: Boolean(contestId),
    retry: false,
    refetchInterval: (read) => contestRefetchInterval(read.state.data?.contest.status),
  });
  const contest = query.data;
  const seenStatus = useRef<ContestStatus | undefined>(undefined);
  useEffect(() => {
    if (!contest) {
      return;
    }
    refreshOnContestStatusChange(queryClient, seenStatus.current, contest.status, dependentReads(contest));
    seenStatus.current = contest.status;
    // The reads depend on the contest alone; a new function each render is not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contest?.status, contest?.id, queryClient]);
  return query;
}

import { queryOptions, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ContestStatus } from '@poolmaster/contract';
import { getContestOptions, getContestQueryKey, getContestStatusOptions, type ContestDetailDto, type ContestStatusDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { asOfRead, timedRead, type AsOf } from '@/lib/timed-read';
import { refreshOnContestStatusChange } from './contest-status';

/** One contest's read: what a write that changes the contest, its entry counts or the viewer's entries makes stale. */
export function contestReads(contestId: string) {
  return [readsOf(getContestQueryKey, { path: { contestId } })];
}

/** One contest by id (#1161), as the single-contest read returns it. */
export function contestQueryOptions(contestId: string) {
  return queryOptions({
    ...getContestOptions({ path: { contestId } }),
    select: (answer) => answer.contest,
    enabled: Boolean(contestId),
    retry: false,
  });
}

/** One contest by id, for a reader that is not a page's frame. */
export function useContestQuery(contestId: string) {
  return useQuery(contestQueryOptions(contestId));
}

/** What the status check answers of a contest that the contest read answers too: one of these differing is a change. */
const CHECKED_FIELDS = ['status', 'updatedAt', 'locksAt', 'startsAt', 'drawnAt'] as const satisfies ReadonlyArray<keyof ContestStatusDto & keyof ContestDetailDto>;

/**
 * Reads the contest again when `isChanged` says an answer (`receivedAt`, when this client got it)
 * does not match it. Each answer is compared once, whichever arrived first: a contest read sent
 * before go-live can arrive after the check that says it is live, which asks for no more checks.
 * So an answer costs one more contest read at most.
 */
function useContestReadAgain(contestId: string, receivedAt: number, isChanged: (contest: ContestDetailDto) => boolean) {
  const queryClient = useQueryClient();
  const handled = useRef(0);
  useEffect(() => {
    if (receivedAt === handled.current) return;
    const { queryKey } = getContestOptions({ path: { contestId } });
    const held = queryClient.getQueryState(queryKey);
    if (held?.data === undefined) return;
    handled.current = receivedAt;
    if (isChanged(held.data.contest)) {
      void queryClient.invalidateQueries({ queryKey: readsOf(getContestQueryKey, { path: { contestId } }) });
    }
  });
}

/**
 * Watches one contest by the status check (#4095): asked on load, when the API says to ask again,
 * and when the tab is looked at again. The contest itself is read again only when the check says
 * something of it changed.
 */
function useContestStatusCheck(contestId: string) {
  const check = useQuery({
    ...timedRead(getContestStatusOptions({ path: { contestId } }), 'contestStatus'),
    select: (answer) => answer.contestStatus,
    enabled: Boolean(contestId),
    // The next check may be days away, so one that fails is asked again now.
    retry: 3,
  });
  const answer = check.data;
  useContestReadAgain(contestId, check.dataUpdatedAt, (contest) => answer !== undefined && CHECKED_FIELDS.some((field) => (contest[field] ?? null) !== answer[field]));
  return check;
}

/**
 * Reads the contest again when its board, which is polled while it is live, answers another status
 * than the page holds: how a live contest's page learns it is final, once the status check has
 * nothing left to watch for.
 */
export function useContestStatusOfBoard(contestId: string, board: { data: { contestStatus: ContestStatus } | undefined; dataUpdatedAt: number }) {
  const { data, dataUpdatedAt } = board;
  useContestReadAgain(contestId, dataUpdatedAt, (contest) => data !== undefined && contest.status !== data.contestStatus);
}

/**
 * Reads the contest again when an entry being watched has just settled (its read asked for more
 * checks and now asks for none): how the entry's own page, with no board under it, learns its
 * contest is final. An entry settled when it was opened reads nothing more.
 */
export function useContestOnceSettled(contestId: string, standing: { checkAgainAt: string | null } | undefined) {
  const queryClient = useQueryClient();
  const isWatched = useRef(false);
  const checkAgainAt = standing?.checkAgainAt;
  useEffect(() => {
    if (checkAgainAt === undefined) return;
    if (checkAgainAt === null && isWatched.current) {
      void queryClient.invalidateQueries({ queryKey: readsOf(getContestQueryKey, { path: { contestId } }) });
    }
    isWatched.current = checkAgainAt !== null;
  }, [checkAgainAt, contestId, queryClient]);
}

/**
 * Keeps a page of a contest it already holds in step with it: the contest is read again when the
 * status check says it changed (#4095). When the contest's status changes, `dependentReads` names
 * the page's own live read, which is then read again at once: its own poll starts at go-live and
 * reads the final standings at settlement. They are read again too when the check has nothing left
 * to watch for and the status is the same: a contest still being set up past its lock. Answers
 * when the check was last answered, for a time counted down on the page. It reads no contest
 * itself, so a page whose frame has read it asks once.
 */
export function useLiveContest(contestId: string, contest: ContestDetailDto | undefined, dependentReads: (contest: ContestDetailDto) => readonly QueryKey[]): AsOf | null {
  const queryClient = useQueryClient();
  const check = useContestStatusCheck(contestId);
  const seenStatus = useRef<ContestStatus | undefined>(undefined);
  useEffect(() => {
    if (!contest) {
      return;
    }
    refreshOnContestStatusChange(queryClient, seenStatus.current, contest.status, dependentReads(contest));
    seenStatus.current = contest.status;
  }, [contest, dependentReads, queryClient]);
  const isWatched = useRef(false);
  const answer = check.data;
  useEffect(() => {
    if (!answer || !contest) return;
    if (isWatched.current && answer.checkAgainAt === null && answer.status === contest.status) {
      for (const queryKey of dependentReads(contest)) void queryClient.invalidateQueries({ queryKey });
    }
    isWatched.current = answer.checkAgainAt !== null;
  }, [answer, contest, dependentReads, queryClient]);
  return asOfRead(check);
}

/** One contest by id, read on load and kept in step (`useLiveContest`), for a page whose frame does not read it. */
export function useLiveContestQuery(contestId: string, dependentReads: (contest: ContestDetailDto) => readonly QueryKey[]) {
  const contestQuery = useContestQuery(contestId);
  return { contestQuery, asOf: useLiveContest(contestId, contestQuery.data, dependentReads) };
}

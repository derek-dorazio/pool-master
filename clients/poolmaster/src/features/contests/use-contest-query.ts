import { queryOptions, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ContestStatus } from '@poolmaster/contract';
import { getContestOptions, getContestQueryKey, getContestStatusOptions, type ContestDetailDto, type ContestStatusDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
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

/** The longest wait a browser timer keeps: one set for longer fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** When an answer was made, and when to ask again. */
export type CheckTimes = Pick<ContestStatusDto, 'answeredAt' | 'checkAgainAt'>;

/**
 * How long until the API wants to be asked again: its `checkAgainAt`, counted from its own clock
 * (`answeredAt`), so a device whose clock is wrong still waits the right time. False when it wants
 * no more checks. A wait longer than a timer keeps ends early, and the next answer sets the rest.
 */
export function nextCheckIn(check: CheckTimes | undefined): number | false {
  if (!check?.checkAgainAt) return false;
  return Math.min(Date.parse(check.checkAgainAt) - Date.parse(check.answeredAt), LONGEST_TIMER_MS);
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
    ...getContestStatusOptions({ path: { contestId } }),
    select: (answer) => answer.contestStatus,
    enabled: Boolean(contestId),
    // The next check may be days away, so one that fails is asked again now.
    retry: 3,
    refetchInterval: (read) => nextCheckIn(read.state.data?.contestStatus),
    refetchOnWindowFocus: 'always',
  });
  const answer = check.data;
  useContestReadAgain(contestId, check.dataUpdatedAt, (contest) => answer !== undefined && CHECKED_FIELDS.some((field) => (contest[field] ?? null) !== answer[field]));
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
 * One contest by id, for a page that shows a live read under it: read on load, and again when the
 * status check says it changed (#4095). When the contest's status changes, `dependentReads` names
 * that read, which is then read again at once: its own poll starts at go-live and reads the final
 * standings at settlement.
 */
export function useLiveContestQuery(contestId: string, dependentReads: (contest: ContestDetailDto) => readonly QueryKey[]) {
  const queryClient = useQueryClient();
  const query = useContestQuery(contestId);
  useContestStatusCheck(contestId);
  const contest = query.data;
  const seenStatus = useRef<ContestStatus | undefined>(undefined);
  useEffect(() => {
    if (!contest) {
      return;
    }
    refreshOnContestStatusChange(queryClient, seenStatus.current, contest.status, dependentReads(contest));
    seenStatus.current = contest.status;
  }, [contest, dependentReads, queryClient]);
  return query;
}

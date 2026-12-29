import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ContestStatus } from '@poolmaster/contract';
import {
  getBracketLeaderboardOptions,
  getBracketLeaderboardQueryKey,
  getContestEntryStandingOptions,
  getContestEntryStandingQueryKey,
  getContestLeaderboardOptions,
  getContestLeaderboardQueryKey,
  getPickEmLeaderboardOptions,
  getPickEmLeaderboardQueryKey,
  getSquaresBoardQueryKey,
  getSurvivorLeaderboardOptions,
  getSurvivorLeaderboardQueryKey,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { hasErrorCode } from '@/lib/errors';
import { leaderboardRefusalOf } from './contest-leaderboard';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { nextCheckIn, useContestOnceSettled, useContestStatusOfBoard, type CheckTimes } from './use-contest-query';

/**
 * A contest's standings reads, whichever board its type has (the roster board on every event, a
 * bracket's, a pick'em's, a survivor's, a squares board): what a status change or a write that
 * moves places makes stale, with the entries opened from them.
 */
export function leaderboardReads(contestId: string) {
  const path = { path: { contestId } };
  return [
    readsOf(getContestLeaderboardQueryKey, path),
    readsOf(getBracketLeaderboardQueryKey, path),
    readsOf(getPickEmLeaderboardQueryKey, path),
    readsOf(getSurvivorLeaderboardQueryKey, path),
    readsOf(getSquaresBoardQueryKey, path),
    readsOf(getContestEntryStandingQueryKey, path),
  ];
}

/**
 * Whether to ask at once for a read again after it fails, where the answer sets the time of the
 * next one: with no answer there is no such time, so the page would stay on its error. Not where
 * the API refused: another read says the same.
 */
function isAskedAgainNow(failures: number, error: unknown): boolean {
  return failures < 3 && leaderboardRefusalOf(error) === undefined && !hasErrorCode(error, 'CONTEST_ENTRY_NOT_FOUND');
}

/**
 * One entry's opened leaderboard row (#4096), or its own page: its place and total in the contest,
 * and its picks in one covered slot as the viewer may see them. Read again when the API says to,
 * and never once that slot has settled.
 */
export function useContestEntryStandingQuery({ contestId, contestSeasonSlotId, entryId }: {
  contestId: string;
  contestSeasonSlotId: string;
  entryId: string;
}) {
  const standing = useQuery({
    ...getContestEntryStandingOptions({ path: { contestId, entryId }, query: { contestSeasonSlotId } }),
    retry: isAskedAgainNow,
    refetchInterval: (read) => nextCheckIn(read.state.data),
  });
  useContestOnceSettled(contestId, standing.data);
  return standing;
}

/**
 * A prediction board's My entries (#3173): asked only when on, so with it off the read is the
 * whole board's, one query with the board that heads the page; kept while the next answer loads.
 */
function mineQuery(mine: boolean | undefined) {
  return mine ? { query: { mine: true } } : {};
}

/** Every leaderboard's cadence: read while enabled, polled while the contest is live, no retry. */
function leaderboardCadence(contestId: string, status: ContestStatus | null | undefined, enabled = true) {
  return {
    enabled: Boolean(contestId) && enabled,
    retry: false,
    refetchInterval: shouldPollContestEntries(status) ? CONTEST_POLL_INTERVAL_MS : false,
  } as const;
}

/** A board read again when its own answer says to (#4097): every 30 seconds while the contest is live, and not on a timer once it is final. */
const BOARD_CADENCE = {
  retry: isAskedAgainNow,
  refetchInterval: (read: { state: { data?: CheckTimes } }) => nextCheckIn(read.state.data),
} as const;

/**
 * The leaderboard of a contest that picks a lineup (#112). `sportEventId` picks which of the
 * contest's events its round is said for (#713); without it the server says the latest one whose
 * picks are revealed. `mine` and `search` ask the API for only the viewer's entries and the entries
 * a search matches (#3173), each at its place on the whole board; a read narrowed by either keeps
 * showing its last answer while the next one loads, so typing a search never blanks the board.
 */
export function useContestLeaderboardQuery(
  contestId: string,
  options: { enabled?: boolean; sportEventId?: string | null; mine?: boolean; search?: string } = {},
) {
  const query = {
    ...(options.sportEventId ? { sportEventId: options.sportEventId } : {}),
    ...(options.mine ? { mine: true } : {}),
    ...(options.search?.trim() ? { search: options.search } : {}),
  };
  const isNarrowed = query.mine !== undefined || query.search !== undefined;
  const board = useQuery({
    ...getContestLeaderboardOptions({ path: { contestId }, ...(Object.keys(query).length > 0 ? { query } : {}) }),
    ...BOARD_CADENCE,
    enabled: Boolean(contestId) && options.enabled !== false,
    ...(isNarrowed ? { placeholderData: keepPreviousData } : {}),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/**
 * A board's cadence, and, for a read narrowed to My entries, its last answer kept on screen
 * while the next one loads.
 */
function narrowableCadence(contestId: string, status: ContestStatus | null | undefined, options: { enabled?: boolean; mine?: boolean }) {
  return {
    ...leaderboardCadence(contestId, status, options.enabled),
    ...(options.mine ? { placeholderData: keepPreviousData } : {}),
  };
}

/**
 * A bracket contest's leaderboard (#721), on the same cadence.
 */
export function useBracketLeaderboardQuery(
  contestId: string,
  options: { enabled?: boolean; mine?: boolean } = {},
) {
  const board = useQuery({
    ...getBracketLeaderboardOptions({ path: { contestId }, ...mineQuery(options.mine) }),
    ...BOARD_CADENCE,
    enabled: Boolean(contestId) && options.enabled !== false,
    ...(options.mine ? { placeholderData: keepPreviousData } : {}),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/**
 * A pick'em contest's season leaderboard (#718): every week's points and places in one read, on
 * the same cadence, so a week under way moves as its games are played.
 */
export function usePickEmLeaderboardQuery(contestId: string, status: ContestStatus | null | undefined, options: { enabled?: boolean; mine?: boolean } = {}) {
  const board = useQuery({
    ...getPickEmLeaderboardOptions({ path: { contestId }, ...mineQuery(options.mine) }),
    ...narrowableCadence(contestId, status, options),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/**
 * A survivor contest's leaderboard (#719): who is still in and when each entry went out, on the
 * same cadence, so a week under way moves as its games are played.
 */
export function useSurvivorLeaderboardQuery(contestId: string, status: ContestStatus | null | undefined, options: { enabled?: boolean; mine?: boolean } = {}) {
  const board = useQuery({
    ...getSurvivorLeaderboardOptions({ path: { contestId }, ...mineQuery(options.mine) }),
    ...narrowableCadence(contestId, status, options),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

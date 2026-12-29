import { keepPreviousData, useQuery } from '@tanstack/react-query';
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

/** What a read narrowed to My entries, a search or both asks; null for the whole board's. */
function narrowingQuery({ mine, search }: { mine?: boolean; search?: string }) {
  const query = { ...(mine ? { mine: true } : {}), ...(search?.trim() ? { search } : {}) };
  return Object.keys(query).length > 0 ? query : null;
}

/** What a page asks a board for: nothing while not `enabled`, the viewer's entries with `mine`, those a `search` finds. */
interface BoardAsk {
  enabled?: boolean;
  mine?: boolean;
  search?: string;
}

/**
 * How every board is read (#4097): again when its own answer says to, which is every 30 seconds
 * while the contest is live and never on a timer once it is final. A read narrowed to My entries or
 * a search keeps showing its last answer while the next one loads, so typing never blanks the board.
 */
function boardCadence(contestId: string, { enabled = true, ...narrowing }: BoardAsk) {
  return {
    retry: isAskedAgainNow,
    refetchInterval: (read: { state: { data?: CheckTimes } }) => nextCheckIn(read.state.data),
    enabled: Boolean(contestId) && enabled,
    ...(narrowingQuery(narrowing) ? { placeholderData: keepPreviousData } : {}),
  };
}

/** A board's path, and what it is narrowed to: only the viewer's entries, and those a search matches (#3173), each at its place on the whole board. */
function boardRequest(contestId: string, ask: BoardAsk) {
  const narrowing = narrowingQuery(ask);
  return { path: { contestId }, ...(narrowing ? { query: narrowing } : {}) };
}

/**
 * The leaderboard of a contest that picks a lineup (#112). `sportEventId` picks which of the
 * contest's events its round is said for (#713); without it the server says the latest one whose
 * picks are revealed.
 */
export function useContestLeaderboardQuery(contestId: string, options: BoardAsk & { sportEventId?: string | null } = {}) {
  const request = boardRequest(contestId, options);
  const board = useQuery({
    ...getContestLeaderboardOptions(options.sportEventId ? { ...request, query: { sportEventId: options.sportEventId, ...request.query } } : request),
    ...boardCadence(contestId, options),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/** A bracket contest's leaderboard (#721), whose table searches its own rows. */
export function useBracketLeaderboardQuery(contestId: string, options: Omit<BoardAsk, 'search'> = {}) {
  const board = useQuery({
    ...getBracketLeaderboardOptions({ path: { contestId }, ...(options.mine ? { query: { mine: true } } : {}) }),
    ...boardCadence(contestId, options),
  });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/** A pick'em contest's season leaderboard (#718). */
export function usePickEmLeaderboardQuery(contestId: string, options: BoardAsk = {}) {
  const board = useQuery({ ...getPickEmLeaderboardOptions(boardRequest(contestId, options)), ...boardCadence(contestId, options) });
  useContestStatusOfBoard(contestId, board);
  return board;
}

/** A survivor contest's leaderboard (#719): who is still in and when each entry went out. */
export function useSurvivorLeaderboardQuery(contestId: string, options: BoardAsk = {}) {
  const board = useQuery({ ...getSurvivorLeaderboardOptions(boardRequest(contestId, options)), ...boardCadence(contestId, options) });
  useContestStatusOfBoard(contestId, board);
  return board;
}

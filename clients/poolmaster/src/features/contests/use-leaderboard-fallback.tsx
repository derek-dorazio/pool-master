import { displayString } from '@poolmaster/contract/display-strings';
import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, type ReactElement } from 'react';
import { ErrorState, LoadingState } from '@/features/shared/ui';
import { ApiError, errorCodeMessage, isRefusal, refusalCodeOf } from '@/lib/errors';
import { getLogger } from '@/lib/logger';

/** What a board reads of its query. */
export type BoardRead<Board = unknown> = Pick<UseQueryResult<Board, unknown>, 'data' | 'error' | 'isError' | 'isLoading'> & { refetch: () => Promise<unknown> };

/**
 * A board's two reads as one for `useLeaderboardFallback` (#3173): the whole board, which heads
 * the page, and the rows the API answers for My entries or a search. With neither asked the two
 * are one query, so this is that one read. The board shows once both are there.
 */
export function bothReads(whole: BoardRead, shown: BoardRead): BoardRead {
  return {
    data: whole.data === undefined || shown.data === undefined ? undefined : whole.data,
    error: whole.error ?? shown.error,
    isError: whole.isError || shown.isError,
    isLoading: whole.isLoading || shown.isLoading,
    refetch: () => Promise.all([whole.refetch(), shown.refetch()]),
  };
}

/**
 * What a board shows while its first read loads or after that fails, logged once per failure, or null
 * once the board is there. The error's test id carries the refusal's code, so a browser test can
 * tell picks-hidden from a membership refusal or a server failure.
 */
export function useLeaderboardFallback(
  query: BoardRead,
  { action, contestId }: { action: string; contestId: string },
): ReactElement | null {
  const { error, isError } = query;
  useEffect(() => {
    if (isError) {
      getLogger().child({ feature: 'contest-leaderboard' }).warn(
        { action, data: { contestId }, err: error },
        'Contest leaderboard failed to load',
      );
    }
  }, [action, contestId, error, isError]);

  if (query.isLoading) {
    return <LoadingState body={displayString('page.contests.boardLoading')} />;
  }
  // A later read that goes wrong keeps the board already here; one the API refuses takes it away.
  if (query.data === undefined || isRefusal(error)) {
    // A refusal (picks hidden, not a member) will not change on a second read, so it offers no Try again.
    const refusalCode = isRefusal(error) ? refusalCodeOf(error) : undefined;
    return (
      <ErrorState
        body={refusalCode === undefined ? undefined : errorCodeMessage(refusalCode)}
        onRetry={isRefusal(error) ? null : () => void query.refetch()}
        testId={error instanceof ApiError && error.code ? `contest-leaderboard-error-${error.code}` : 'contest-leaderboard-error'}
        title={displayString('page.contests.leaderboardLoadFailed')}
      />
    );
  }
  return null;
}

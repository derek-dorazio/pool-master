import { displayString } from '@poolmaster/contract/display-strings';
import { isApiErrorCode } from '@poolmaster/contract';
import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, type ReactElement } from 'react';
import { ErrorState, LoadingState } from '@/features/shared/ui';
import { ApiError, errorCodeMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { LEADERBOARD_REFUSAL_CODES } from './contest-leaderboard';

type BoardRead = Pick<UseQueryResult<unknown, unknown>, 'data' | 'error' | 'isError' | 'isLoading' | 'refetch'>;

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
    refetch: async () => (await Promise.all([whole.refetch(), shown.refetch()]))[0],
  };
}

/**
 * What a board shows while its read loads or after it fails, logged once per failure, or null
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
  if (isError || query.data === undefined) {
    // A refusal (picks hidden, not a member) will not change on a second read, so it offers no Retry.
    const refusal = error instanceof ApiError && error.code !== undefined && isApiErrorCode(error.code)
      && LEADERBOARD_REFUSAL_CODES.includes(error.code)
      ? errorCodeMessage(error.code)
      : undefined;
    return (
      <ErrorState
        body={refusal}
        onRetry={refusal ? null : () => void query.refetch()}
        testId={error instanceof ApiError && error.code ? `contest-leaderboard-error-${error.code}` : 'contest-leaderboard-error'}
        title={displayString('page.contests.leaderboardLoadFailed')}
      />
    );
  }
  return null;
}

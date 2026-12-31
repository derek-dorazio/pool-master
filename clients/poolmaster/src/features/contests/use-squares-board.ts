import { useQuery } from '@tanstack/react-query';
import { ContestStatus } from '@poolmaster/contract';
import {
  claimSquaresBoxMutation,
  clearSquaresBoxMutation,
  getSquaresBoardOptions,
  getSquaresBoardQueryKey,
  type ContestDetailDto,
  type SquaresBoardResponse,
} from '@/lib/api';
import { apiSaveOnPress, writesThatWait } from '@/lib/api-writes';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { useContestStatusOfBoard } from './use-contest-query';

/** The squares board read, polled while boxes are being claimed and while the game is played. */
export function useSquaresBoardQuery(contest: Pick<ContestDetailDto, 'id' | 'status'>) {
  const board = useQuery({
    ...getSquaresBoardOptions({ path: { contestId: contest.id } }),
    retry: false,
    refetchInterval: contest.status === ContestStatus.OPEN || shouldPollContestEntries(contest.status)
      ? CONTEST_POLL_INTERVAL_MS
      : false,
  });
  useContestStatusOfBoard(contest.id, board);
  return board;
}

/**
 * A press on a box, a claim's or a clear's. The answer is the whole board, each entry's count and
 * `claimRefusal` in it, so it replaces the read; the entry list does not change with a box. A
 * refusal means the board on screen is not the server's, so it is read again.
 */
function boxWrite<TRequest extends { path: { contestId: string } }>(
  mutationOf: Parameters<typeof apiSaveOnPress<SquaresBoardResponse, TRequest>>[0],
  action: 'squares.claim' | 'squares.clear',
) {
  return apiSaveOnPress(mutationOf, {
    log: { feature: 'squares-board', action },
    caches: (board, { path: { contestId } }, fill) => [fill(getSquaresBoardOptions({ path: { contestId } }), board)],
    invalidates: () => [],
    rereadsWhenRefused: ({ path: { contestId } }) => [getSquaresBoardQueryKey({ path: { contestId } })],
    toastWhen: () => null,
  });
}

/** A box claimed for an entry: a press on an empty box. */
export const claimBoxWrite = boxWrite(claimSquaresBoxMutation, 'squares.claim');
export type ClaimBoxRequest = Parameters<typeof claimBoxWrite.effects.invalidates>[1];

/** A box given back: a press on a held box. */
export const clearBoxWrite = boxWrite(clearSquaresBoxMutation, 'squares.clear');
export type ClearBoxRequest = Parameters<typeof clearBoxWrite.effects.invalidates>[1];

/** One box at a time: a claim and a clear wait for each other. */
writesThatWait(claimBoxWrite, clearBoxWrite);

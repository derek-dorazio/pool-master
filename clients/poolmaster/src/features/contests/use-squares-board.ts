import { useQuery } from '@tanstack/react-query';
import { ContestStatus } from '@poolmaster/contract';
import { getSquaresBoardOptions, type ContestDetailDto } from '@/lib/api';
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

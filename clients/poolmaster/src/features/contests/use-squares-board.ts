import { useQuery } from '@tanstack/react-query';
import { ContestStatus } from '@poolmaster/shared/domain';
import { getSquaresBoardOptions, type ContestDto } from '@/lib/api';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';

/** The squares board read, polled while boxes are being claimed and while the game is played. */
export function useSquaresBoardQuery(contest: Pick<ContestDto, 'id' | 'status'>) {
  return useQuery({
    ...getSquaresBoardOptions({ path: { contestId: contest.id } }),
    retry: false,
    refetchInterval: contest.status === ContestStatus.OPEN || shouldPollContestEntries(contest.status)
      ? CONTEST_POLL_INTERVAL_MS
      : false,
  });
}

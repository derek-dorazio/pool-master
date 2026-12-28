import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ContestStatus } from '@poolmaster/contract';
import type { StatusBadgeProps } from '@/features/shared/ui';

/**
 * How often a page re-reads a live contest's standings. The contest itself is not read on it: the
 * API says when to check that (`useLiveContestQuery`, #4095). The backend's own live-scores sync
 * runs every 30-60s, so polling faster would only re-read the same data.
 */
export const CONTEST_POLL_INTERVAL_MS = 30_000;

/** The badge colour for each contest status; Live and Final get their own. */
export const CONTEST_STATUS_TONES: Record<ContestStatus, NonNullable<StatusBadgeProps['tone']>> = {
  DRAFT: 'neutral',
  OPEN: 'active',
  ACTIVE: 'live',
  COMPLETED: 'final',
};

export function shouldPollContestEntries(status: ContestStatus | null | undefined) {
  return status === ContestStatus.ACTIVE;
}

/**
 * Call from a contest read with the status it had and the one it just read (#362). When they
 * differ, the reads that depend on it are read again once, straight away: the
 * leaderboard or entries poll keyed on the status would otherwise wait a further interval to
 * start at go-live, and at settlement would stop without ever reading the final standings.
 */
export function refreshOnContestStatusChange(
  queryClient: QueryClient,
  previousStatus: ContestStatus | undefined,
  nextStatus: ContestStatus,
  dependentReads: readonly QueryKey[],
) {
  if (previousStatus && previousStatus !== nextStatus) {
    for (const queryKey of dependentReads) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }
}

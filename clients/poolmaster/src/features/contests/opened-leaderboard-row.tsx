import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto } from '@/lib/api';
import { ErrorState, LoadingState, Text } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import type { ContestCoveredSlot } from './contest-events';
import { slotResultOf } from './entry-slot-result';
import { EntryStandingBody } from './entry-standing-body';
import { useContestEntryStandingQuery } from './use-contest-leaderboard';

/**
 * What a leaderboard row shows once it is opened (#4097): the entry's picks in one slot and how
 * they are doing, read by the entry's id when the viewer opens it and by nothing before. In a
 * contest of several events or weeks, the entry's own place and total in that one lead them, since
 * the row's are the contest's.
 */
export function OpenedLeaderboardRow({ contest, entryId, isMine, slot }: {
  contest: ContestDetailDto;
  entryId: string;
  isMine: boolean;
  slot: ContestCoveredSlot;
}) {
  const { data, error, refetch } = useContestEntryStandingQuery({ contestId: contest.id, contestSeasonSlotId: slot.contestSeasonSlotId, entryId });
  if (!data) {
    return error === null
      ? <LoadingState body={displayString('page.contests.standingLoading')} testId={`leaderboard-row-loading-${entryId}`} />
      : (
        <ErrorState
          body={extractErrorMessage(error, { fallback: displayString('page.contests.standingLoadFailed') })}
          onRetry={() => void refetch()}
          testId={`leaderboard-row-error-${entryId}`}
        />
      );
  }
  const slotResult = slotResultOf(contest, slot, data);
  return (
    <>
      {slotResult === null ? null : (
        <div className="px-4 py-2">
          <Text as="p" data-testid={`leaderboard-row-slot-${entryId}`} variant="caption">
            {displayString('page.contests.standingSlotResult', slotResult)}
          </Text>
        </div>
      )}
      <EntryStandingBody contest={contest} entry={data} isMine={isMine} />
    </>
  );
}

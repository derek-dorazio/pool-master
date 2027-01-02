import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto } from '@/lib/api';
import { Button } from '@/features/shared/ui';
import { withdrawEntryWrite } from './components/withdraw-entry';

/**
 * Withdraw (#2673): removes one of the viewer's team's entries, named on its row and in the
 * confirm step, with its picks. Shown on each of the viewer's own entries only while the contest
 * read's `canWithdraw` says so, which is until the entry cutoff; a refusal shows inside the
 * dialog and keeps it open.
 */
export function WithdrawEntryButton({ contest, entryId, entryName }: { contest: Pick<ContestDetailDto, 'id'>; entryId: string; entryName: string }) {
  return (
    <Button
      action={{ write: withdrawEntryWrite, request: { path: { contestId: contest.id, entryId } }, shown: { entryName } }}
      aria-label={displayString('page.contests.withdrawEntryOf', { name: entryName })}
      data-action="withdraw"
      data-testid={`contest-board-withdraw-entry-${entryId}`}
      size="xs"
      variant="secondary"
    >
      {displayString('page.contests.withdrawEntry')}
    </Button>
  );
}

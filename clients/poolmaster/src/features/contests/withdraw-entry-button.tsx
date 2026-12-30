import { displayString } from '@poolmaster/contract/display-strings';
import { withdrawContestEntryMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { Button } from '@/features/shared/ui';
import { contestEntryWriteReads } from './use-contest-entries';

const withdrawEntryWrite = apiWrite(withdrawContestEntryMutation, {
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  // The answer names no entry, so the row that was pressed hands over its name.
  saved: (_answer, _request, shown: { entryName: string }) => ({
    title: displayString('page.contests.withdrawEntryDone', { name: shown.entryName }),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.contests.withdrawEntryFailed') },
  // One way: the entry and its picks are gone, so it asks first, naming the entry.
  asks: {
    title: (_request, shown) => displayString('page.contests.withdrawEntryTitle', { name: shown.entryName }),
    consequence: (_request, shown) => displayString('page.contests.withdrawEntryFacts', { name: shown.entryName }),
    confirmLabel: displayString('page.contests.withdrawEntry'),
    tone: 'danger',
  },
  log: { feature: 'withdraw-entry-button', action: 'contestEntry.withdraw' },
});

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

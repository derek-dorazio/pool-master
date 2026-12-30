import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { withdrawContestEntryMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { Button, ConfirmDialog } from '@/features/shared/ui';
import { contestEntryWriteReads } from './use-contest-entries';

const withdrawEntryWrite = apiWrite(withdrawContestEntryMutation, {
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  // The answer names no entry, so the row that was pressed hands over its name.
  saved: (_answer, _request, shown: { entryName: string }) => ({
    title: displayString('page.contests.withdrawEntryDone', { name: shown.entryName }),
    tone: 'success',
  }),
  log: { feature: 'withdraw-entry-button', action: 'contestEntry.withdraw' },
});

/**
 * Withdraw (#2673): removes one of the viewer's team's entries, named on its row and in the
 * confirm step, with its picks. Shown on each of the viewer's own entries only while the contest
 * read's `canWithdraw` says so, which is until the entry cutoff; a refusal shows inside the
 * dialog and keeps it open.
 */
export function WithdrawEntryButton({ contest, entryId, entryName }: { contest: Pick<ContestDetailDto, 'id'>; entryId: string; entryName: string }) {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const withdraw = useWrite(withdrawEntryWrite);
  const confirm = async () => {
    const outcome = await withdraw.run({ path: { contestId: contest.id, entryId } }, { entryName });
    if (outcome.saved) setIsDialogOpen(false);
  };

  return (
    <>
      <Button
        aria-label={displayString('page.contests.withdrawEntryOf', { name: entryName })}
        data-action="withdraw"
        data-testid={`contest-board-withdraw-entry-${entryId}`}
        onClick={() => {
          withdraw.reset();
          setIsDialogOpen(true);
        }}
        size="xs"
        variant="secondary"
      >
        {displayString('page.contests.withdrawEntry')}
      </Button>
      <ConfirmDialog
        confirmLabel={displayString('page.contests.withdrawEntry')}
        confirmTestId={`contest-board-withdraw-entry-${entryId}-confirm`}
        description={displayString('page.contests.withdrawEntryFacts', { name: entryName })}
        error={withdraw.error === null
          ? null
          : extractErrorMessage(withdraw.error, { fallback: displayString('page.contests.withdrawEntryFailed') })}
        isPending={withdraw.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => void confirm()}
        // Opened by its button, so the one change the dialog reports is a close (Escape).
        onOpenChange={() => setIsDialogOpen(false)}
        open={isDialogOpen}
        testId={`contest-board-withdraw-entry-${entryId}-dialog`}
        title={displayString('page.contests.withdrawEntryTitle', { name: entryName })}
        tone="danger"
      />
    </>
  );
}

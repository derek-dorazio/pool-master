import { displayString } from '@poolmaster/shared/display-strings';
import { useState } from 'react';
import { withdrawContestEntry } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { Button, ConfirmDialog, showToast } from '@/features/shared/ui';
import { entryWriteKeys } from './use-contest-entries';

/**
 * Withdraw (#2673): removes one of the viewer's team's entries, named on its row and in the
 * confirm step, with its picks. Shown on each of the viewer's own entries only while the contest
 * read's `canWithdraw` says so, which is until the entry cutoff; a refusal shows inside the
 * dialog and keeps it open.
 */
export function WithdrawEntryButton({ contestId, entryId, entryName }: { contestId: string; entryId: string; entryName: string }) {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const withdraw = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await withdrawContestEntry({ path: { contestId, entryId } });
      if (!response.data) {
        throwApiError(response.error, 'Contest entry withdrawal response is missing data.');
      }
      return response.data;
    },
    onSuccess: () => {
      setIsDialogOpen(false);
      showToast({ title: displayString('page.contests.withdrawEntryDone', { name: entryName }), tone: 'success' });
    },
    invalidates: entryWriteKeys(contestId),
  });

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
        error={withdraw.isError
          ? extractErrorMessage(withdraw.error, { fallback: displayString('page.contests.withdrawEntryFailed') })
          : null}
        isPending={withdraw.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => withdraw.mutate()}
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

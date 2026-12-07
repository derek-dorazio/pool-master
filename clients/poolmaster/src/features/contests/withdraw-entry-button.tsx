import { displayString } from '@poolmaster/shared/display-strings';
import { useState } from 'react';
import { leaveContest } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { Button, ConfirmDialog, showToast } from '@/features/shared/ui';
import { entryWriteKeys } from './use-contest-entries';

/**
 * Withdraw entry (#2673): removes the viewer's team's entry, with its picks, after a confirm step.
 * Shown only while the contest read's `canWithdraw` says so, which is until the entry cutoff; a
 * refusal shows inside the dialog and keeps it open.
 */
export function WithdrawEntryButton({ contestId }: { contestId: string }) {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const withdraw = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await leaveContest({ path: { contestId } });
      if (!response.data) {
        throwApiError(response.error, 'Contest entry withdrawal response is missing data.');
      }
      return response.data;
    },
    onSuccess: () => {
      setIsDialogOpen(false);
      showToast({ title: displayString('page.contests.withdrawEntryDone'), tone: 'success' });
    },
    invalidates: entryWriteKeys(contestId),
  });

  return (
    <>
      <Button
        data-testid="contest-board-withdraw-entry"
        onClick={() => {
          withdraw.reset();
          setIsDialogOpen(true);
        }}
        size="sm"
        variant="secondary"
      >
        {displayString('page.contests.withdrawEntry')}
      </Button>
      <ConfirmDialog
        confirmLabel={displayString('page.contests.withdrawEntry')}
        confirmTestId="contest-board-withdraw-entry-confirm"
        description={displayString('page.contests.withdrawEntryFacts')}
        error={withdraw.isError
          ? extractErrorMessage(withdraw.error, { fallback: displayString('page.contests.withdrawEntryFailed') })
          : null}
        isPending={withdraw.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => withdraw.mutate()}
        // Opened by its button, so the one change the dialog reports is a close (Escape).
        onOpenChange={() => setIsDialogOpen(false)}
        open={isDialogOpen}
        testId="contest-board-withdraw-entry-dialog"
        title={displayString('page.contests.withdrawEntryTitle')}
        tone="danger"
      />
    </>
  );
}

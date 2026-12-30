import { displayString } from '@poolmaster/contract/display-strings';
import { deleteContestMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { ConfirmDialog } from '@/features/shared/ui';
import { createContestMenuReadsOfEveryLeague } from './create-contest/use-create-contest-menu-query';
import { leagueContestReadsOfEveryLeague } from './use-league-contests-query';

const deleteContestWrite = apiWrite(deleteContestMutation, {
  // Neither the request nor the answer names the league. The contest's own reads are left alone:
  // there is nothing left to read.
  invalidates: () => [...leagueContestReadsOfEveryLeague(), ...createContestMenuReadsOfEveryLeague()],
  saved: (_answer, _request, shown: { contestName: string }) => ({ title: displayString('page.contests.deleteToast', { contest: shown.contestName }), tone: 'success' }),
  log: { feature: 'delete-contest-dialog', action: 'contest.delete' },
});

/**
 * "Delete this contest?": removes a contest that was never opened to the league, for good, once
 * the commissioner confirms, and says so in a toast. The contest's own page and the "⋯" on its
 * row in the contests list both ask with it; a refusal shows inside it, which stays open.
 */
export function DeleteContestDialog({
  contestId,
  contestName,
  onDeleted,
  onOpenChange,
  open,
}: {
  contestId: string;
  contestName: string;
  /** Where to go once it is gone, such as back to the list from the contest's own page. */
  onDeleted?: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const remove = useWrite(deleteContestWrite);
  const deleteNow = async () => {
    const outcome = await remove.run({ path: { contestId } }, { contestName });
    if (!outcome.saved) return;
    onOpenChange(false);
    onDeleted?.();
  };

  function closeDialog() {
    if (!remove.isPending) {
      remove.reset();
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.deleteConfirm')}
      error={remove.error !== null
        ? extractErrorMessage(remove.error, {
          fallback: displayString('page.contests.deleteFailed'),
        })
        : null}
      description={displayString('page.contests.deleteDescription', { contest: contestName })}
      isPending={remove.isPending}
      onCancel={closeDialog}
      onConfirm={() => void deleteNow()}
      // Opened from outside the dialog, so the one change it reports is a close (Escape).
      onOpenChange={closeDialog}
      open={open}
      pendingLabel={displayString('page.contests.deleteDeleting')}
      testId="contest-delete-dialog"
      title={displayString('page.contests.deleteTitle')}
      tone="danger"
    />
  );
}

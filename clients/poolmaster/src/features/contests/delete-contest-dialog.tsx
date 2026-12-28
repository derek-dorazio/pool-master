import { displayString } from '@poolmaster/contract/display-strings';
import { deleteContest } from '@/lib/api';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { ConfirmDialog, showToast } from '@/features/shared/ui';
import { createContestMenuReads } from './create-contest/use-create-contest-menu-query';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';

/**
 * "Delete this contest?": removes a contest that was never opened to the league, for good, once
 * the commissioner confirms, and says so in a toast. The contest's own page and the "⋯" on its
 * row in the contests list both ask with it; a refusal shows inside it, which stays open.
 */
export function DeleteContestDialog({
  contestId,
  contestName,
  leagueCode,
  leagueId,
  onDeleted,
  onOpenChange,
  open,
}: {
  contestId: string;
  contestName: string;
  leagueCode: string;
  leagueId: string;
  /** Where to go once it is gone, such as back to the list from the contest's own page. */
  onDeleted?: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const logger = getLogger().child({ feature: 'delete-contest-dialog' });
  const deleteContestMutation = useInvalidatingMutation({
    mutationFn: async () => {
      await deleteContest({ path: { contestId } });
    },
    onSuccess: () => {
      logger.info({ action: 'contest.delete.succeeded', data: { leagueCode, contestId } }, 'Deleted contest');
      onOpenChange(false);
      showToast({ title: displayString('page.contests.deleteToast', { contest: contestName }), tone: 'success' });
      onDeleted?.();
    },
    invalidates: [...leagueContestReads(leagueId), ...managedContestReads(contestId), ...createContestMenuReads(leagueId)],
    onError: (error) => {
      const payload = { action: 'contest.delete.failed', data: { leagueCode, contestId }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest delete was rejected');
      } else {
        logger.error(payload, 'Contest delete failed unexpectedly');
      }
    },
  });

  function closeDialog() {
    if (!deleteContestMutation.isPending) {
      deleteContestMutation.reset();
      onOpenChange(false);
    }
  }

  return (
    <ConfirmDialog
      confirmLabel={displayString('page.contests.deleteConfirm')}
      error={deleteContestMutation.isError
        ? extractErrorMessage(deleteContestMutation.error, {
          fallback: displayString('page.contests.deleteFailed'),
        })
        : null}
      description={displayString('page.contests.deleteDescription', { contest: contestName })}
      isPending={deleteContestMutation.isPending}
      onCancel={closeDialog}
      onConfirm={() => void deleteContestMutation.mutateAsync().catch(() => undefined)}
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

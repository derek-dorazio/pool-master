import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadDto } from '@/lib/api';
import { Notice, ConfirmDialog } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { type ActiveTeamDialog, teamPageFallbackError } from './my-team-shared';
import type { MyTeamLifecycle } from './use-my-team-lifecycle';

/** Why an inactivate or delete failed. Success closes the dialog and shows a toast. */
export function MyTeamLifecycleNotices({ lifecycle }: { lifecycle: MyTeamLifecycle }) {
  const { inactivateError, deleteError } = lifecycle;

  return (
    <>
      {inactivateError ? (
        <Notice tone="danger">{extractErrorMessage(inactivateError, { fallback: teamPageFallbackError() })}</Notice>
      ) : null}
      {deleteError ? (
        <Notice tone="danger">{extractErrorMessage(deleteError, { fallback: teamPageFallbackError() })}</Notice>
      ) : null}
    </>
  );
}

export function MyTeamLifecycleDialogs({
  lifecycle,
  selectedTeam,
  activeDialog,
  setActiveDialog,
}: {
  lifecycle: MyTeamLifecycle;
  /** The team the page shows; the dialogs open only once it has loaded. */
  selectedTeam: SquadDto;
  activeDialog: ActiveTeamDialog;
  setActiveDialog: (dialog: ActiveTeamDialog) => void;
}) {
  // Each dialog is opened by its page button, so the one change it reports is a close (Escape),
  // which Cancel shares. ConfirmDialog offers neither while its write is still running.
  const close = () => {
    lifecycle.clearErrors();
    setActiveDialog(null);
  };

  return (
    <>
      <ConfirmDialog
        confirmLabel={displayString('page.teams.lifecycleInactivate')}
        confirmTestId="my-team-confirm-inactivate"
        description={displayString('page.teams.lifecycleInactivateDesc', { team: selectedTeam.name })}
        isPending={lifecycle.isInactivating}
        onCancel={close}
        onConfirm={() => void lifecycle.inactivateTeam(selectedTeam)}
        onOpenChange={close}
        open={activeDialog === 'inactivate'}
        pendingLabel={displayString('page.teams.lifecycleInactivating')}
        testId="my-team-inactivate-dialog"
        title={displayString('page.teams.manageTeamInactivate', { team: selectedTeam.name })}
        tone="danger"
      />

      <ConfirmDialog
        confirmLabel={displayString('page.teams.lifecycleDelete')}
        confirmTestId="my-team-confirm-delete"
        description={displayString('page.teams.lifecycleDeleteDesc', { team: selectedTeam.name })}
        isPending={lifecycle.isDeleting}
        onCancel={close}
        onConfirm={() => void lifecycle.deleteTeam(selectedTeam)}
        onOpenChange={close}
        open={activeDialog === 'delete'}
        pendingLabel={displayString('page.teams.lifecycleDeleting')}
        testId="my-team-delete-dialog"
        title={displayString('page.teams.manageTeamDelete', { team: selectedTeam.name })}
        tone="danger"
      />
    </>
  );
}

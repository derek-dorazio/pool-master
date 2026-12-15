import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadDto } from '@/lib/api';
import { Notice, ConfirmDialog } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { type ActiveTeamDialog, teamPageFallbackError } from './my-team-shared';
import type { MyTeamLifecycle } from './use-my-team-lifecycle';

/** Why an inactivate or delete failed. Success closes the dialog and shows a toast. */
export function MyTeamLifecycleNotices({ lifecycle }: { lifecycle: MyTeamLifecycle }) {
  const { inactivateTeamMutation, deleteTeamMutation } = lifecycle;

  return (
    <>
      {inactivateTeamMutation.isError ? (
        <Notice tone="danger">{extractErrorMessage(inactivateTeamMutation.error, { fallback: teamPageFallbackError() })}</Notice>
      ) : null}
      {deleteTeamMutation.isError ? (
        <Notice tone="danger">{extractErrorMessage(deleteTeamMutation.error, { fallback: teamPageFallbackError() })}</Notice>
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
  const { inactivateTeamMutation, deleteTeamMutation } = lifecycle;
  // Each dialog is opened by its page button, so the one change it reports is a close (Escape),
  // which Cancel shares. ConfirmDialog offers neither while its write is still running.
  const closeInactivate = () => {
    inactivateTeamMutation.reset();
    setActiveDialog(null);
  };
  const closeDelete = () => {
    deleteTeamMutation.reset();
    setActiveDialog(null);
  };

  return (
    <>
      <ConfirmDialog
        confirmLabel={displayString('page.teams.lifecycleInactivate')}
        confirmTestId="my-team-confirm-inactivate"
        description={displayString('page.teams.lifecycleInactivateDesc', { team: selectedTeam.name })}
        isPending={inactivateTeamMutation.isPending}
        onCancel={closeInactivate}
        onConfirm={() => void inactivateTeamMutation.mutateAsync().catch(() => undefined)}
        onOpenChange={closeInactivate}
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
        isPending={deleteTeamMutation.isPending}
        onCancel={closeDelete}
        onConfirm={() => void deleteTeamMutation.mutateAsync().catch(() => undefined)}
        onOpenChange={closeDelete}
        open={activeDialog === 'delete'}
        pendingLabel={displayString('page.teams.lifecycleDeleting')}
        testId="my-team-delete-dialog"
        title={displayString('page.teams.manageTeamDelete', { team: selectedTeam.name })}
        tone="danger"
      />
    </>
  );
}

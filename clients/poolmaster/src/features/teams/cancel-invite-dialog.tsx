import { displayString } from '@poolmaster/contract/display-strings';
import { revokeInviteLinkMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { ConfirmDialog, showToast } from '@/features/shared/ui';
import type { InviteRow } from './invites-page-helpers';
import { leagueInvitationReads } from './use-league-invitations-query';

const cancelInviteWrite = apiWrite(revokeInviteLinkMutation, {
  invalidates: (_answer, request) => leagueInvitationReads(request.path.id),
  // A refused cancel usually means the invite was settled elsewhere, so its row should go.
  rereadsWhenRefused: (request) => leagueInvitationReads(request.path.id),
  saved: (_answer, _request, shown: { inviteLabel: string }) => ({
    title: displayString('page.teams.rowCancelled', { email: shown.inviteLabel }),
    tone: 'success',
  }),
  log: { feature: 'league-invitations', action: 'leagueInvitations.cancel' },
});

/**
 * "Cancel this invite?". A refusal's reason goes in a toast, not in the question: the list is read
 * again after one, which can take the invite's row away, and the reason outlives it there. #4268 makes the menu row ask and save by itself, and this goes.
 */
export function CancelInviteDialog({ leagueId, onClose, row }: { leagueId: string; onClose: () => void; row: InviteRow }) {
  const { invitation, isEmail, label } = row;
  const cancel = useWrite(cancelInviteWrite);

  async function cancelInvite() {
    const outcome = await cancel.run({ path: { id: leagueId, code: invitation.inviteCode } }, { inviteLabel: label });
    onClose();
    if (!outcome.saved) {
      showToast({
        title: extractErrorMessage(outcome.error, { fallback: displayString('page.teams.rowActionsWeCouldNot2') }),
        tone: 'danger',
      });
    }
  }

  function close() {
    if (!cancel.isPending) onClose();
  }

  return (
    <ConfirmDialog
      cancelLabel={displayString('page.teams.rowActionsKeepIt')}
      confirmLabel={displayString('page.teams.rowActionsCancelInvite')}
      description={isEmail
        ? displayString('page.teams.rowLinkStops', { email: label })
        : displayString('page.teams.rowActionsTheJoinLink')}
      isPending={cancel.isPending}
      onCancel={close}
      onConfirm={() => void cancelInvite()}
      // Drawn only while it is open, so the one change it reports is a close (Escape).
      onOpenChange={close}
      open
      pendingLabel={displayString('page.teams.rowActionsCancelling')}
      testId={`league-waiting-invites-actions-${row.id}-cancel-dialog`}
      title={displayString('page.teams.rowActionsCancelThisInvite')}
      tone="danger"
    />
  );
}

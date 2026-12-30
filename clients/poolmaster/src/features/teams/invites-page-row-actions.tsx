import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { resendLeagueInvitationMutation, revokeInviteLinkMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import {
  ConfirmDialog,
  copyToClipboard,
  RowActionsMenu,
  showToast,
  type RowAction,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import type { InviteRow } from './invites-page-helpers';
import { leagueInvitationReads } from './use-league-invitations-query';

const resendInviteWrite = apiWrite(resendLeagueInvitationMutation, {
  invalidates: (_answer, request) => leagueInvitationReads(request.path.id),
  // A refused resend can still have replaced the code: it is replaced before the email is sent.
  rereadsWhenRefused: (request) => leagueInvitationReads(request.path.id),
  saved: (_answer, _request, shown: { inviteLabel: string }) => ({
    description: displayString('page.teams.rowActionsTheOldLink'),
    title: displayString('page.teams.rowResent', { email: shown.inviteLabel }),
    tone: 'success',
  }),
  log: { feature: 'league-invitations', action: 'leagueInvitations.resend' },
});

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
 * The "⋯" on an invite's row: copy its link (not once it has expired, as it no longer works),
 * resend an email invite with a new link, or cancel the invite after asking. Each ends in a toast.
 */
export function InvitesPageRowActions({
  isInactiveLeague,
  leagueId,
  row,
}: {
  isInactiveLeague: boolean;
  leagueId: string;
  row: InviteRow;
}) {
  const { invitation, isEmail, isExpired, label, link } = row;
  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const testPrefix = `league-invitation-actions-${invitation.id}`;

  const resend = useWrite(resendInviteWrite);
  const cancel = useWrite(cancelInviteWrite);

  // A refusal's reason goes in a toast, not on the row: the list is read again after one, which
  // can take the row away (and its dialog with it), and the toast outlives both.
  async function resendInvite() {
    const outcome = await resend.run({ path: { id: leagueId, invitationId: invitation.id } }, { inviteLabel: label });
    if (!outcome.saved) {
      showToast({
        title: extractErrorMessage(outcome.error, { fallback: displayString('page.teams.rowActionsWeCouldNot') }),
        tone: 'danger',
      });
    }
  }

  async function cancelInvite() {
    const outcome = await cancel.run({ path: { id: leagueId, code: invitation.inviteCode } }, { inviteLabel: label });
    setIsCancelOpen(false);
    if (!outcome.saved) {
      showToast({
        title: extractErrorMessage(outcome.error, { fallback: displayString('page.teams.rowActionsWeCouldNot2') }),
        tone: 'danger',
      });
    }
  }

  async function copyLink() {
    if (await copyToClipboard(link)) {
      showToast({ title: displayString('page.teams.rowActionsInviteLinkCopied'), tone: 'success' });
      return;
    }
    showToast({
      description: <span className="break-all font-mono" data-testid={`league-invitation-link-${invitation.id}`}>{link}</span>,
      title: displayString('page.teams.rowActionsCouldntCopyThe'),
      tone: 'danger',
    });
  }

  function closeCancelDialog() {
    if (!cancel.isPending) {
      setIsCancelOpen(false);
    }
  }

  const actions: RowAction[] = [
    // While a resend replaces the code, the old link is dying, so there is nothing to copy yet.
    ...(isExpired || resend.isPending ? [] : [{ label: displayString('page.teams.rowActionsCopyLink'), onSelect: () => void copyLink(), testId: `${testPrefix}-copy` }]),
    ...(isEmail && !isInactiveLeague && !resend.isPending
      ? [{ label: displayString('page.teams.rowActionsResend'), onSelect: () => void resendInvite(), testId: `${testPrefix}-resend` }]
      : []),
    { label: displayString('page.teams.rowActionsCancelInvite'), onSelect: () => setIsCancelOpen(true), testId: `${testPrefix}-cancel`, tone: 'danger' },
  ];

  return (
    <>
      <RowActionsMenu actions={actions} label={displayString('page.teams.rowActionsFor', { name: label })} testId={testPrefix} />
      <ConfirmDialog
        cancelLabel={displayString('page.teams.rowActionsKeepIt')}
        confirmLabel={displayString('page.teams.rowActionsCancelInvite')}
        description={isEmail
          ? displayString('page.teams.rowLinkStops', { email: label })
          : displayString('page.teams.rowActionsTheJoinLink')}
        isPending={cancel.isPending}
        onCancel={closeCancelDialog}
        onConfirm={() => void cancelInvite()}
        onOpenChange={(open) => {
          if (open) {
            setIsCancelOpen(true);
            return;
          }
          closeCancelDialog();
        }}
        open={isCancelOpen}
        pendingLabel={displayString('page.teams.rowActionsCancelling')}
        testId={`${testPrefix}-cancel-dialog`}
        title={displayString('page.teams.rowActionsCancelThisInvite')}
        tone="danger"
      />
    </>
  );
}

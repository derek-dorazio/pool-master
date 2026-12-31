import { displayString } from '@poolmaster/contract/display-strings';
import { resendLeagueInvitationMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import {
  copyToClipboard,
  showToast,
  writingRow,
  type RowAction,
} from '@/features/shared/ui';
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
  refused: { fallback: displayString('page.teams.rowActionsWeCouldNot') },
  log: { feature: 'league-invitations', action: 'leagueInvitations.resend' },
});

/** Copies an invite's link, or leaves it on screen to copy by hand when the browser refuses. */
async function copyInviteLink({ id, link }: InviteRow) {
  if (await copyToClipboard(link)) {
    showToast({ title: displayString('page.teams.rowActionsInviteLinkCopied'), tone: 'success' });
    return;
  }
  showToast({
    description: <span className="break-all font-mono" data-testid={`league-invitation-link-${id}`}>{link}</span>,
    title: displayString('page.teams.rowActionsCouldntCopyThe'),
    tone: 'danger',
  });
}

/**
 * The "⋯" on an invite's row: copy its link (not once it has expired, as it no longer works),
 * resend an email invite with a new link, or cancel the invite after asking. Each ends in a toast.
 */
export function inviteRowActions(row: InviteRow, { isInactiveLeague, leagueId, onCancel }: { isInactiveLeague: boolean; leagueId: string; onCancel: (row: InviteRow) => void }): RowAction[] {
  const { id, invitation, label } = row;
  const testPrefix = `league-waiting-invites-actions-${id}`;
  return [
    ...(!invitation.canAccept ? [] : [{ label: displayString('page.teams.rowActionsCopyLink'), onSelect: () => void copyInviteLink(row), testId: `${testPrefix}-copy` }]),
    // The menu holds its rows while a resend replaces the code: the old link is dying, so there is nothing to copy yet.
    ...(invitation.canResend && !isInactiveLeague
      ? [writingRow({
          action: { write: resendInviteWrite, request: { path: { id: leagueId, invitationId: id } }, shown: { inviteLabel: label } },
          label: displayString('page.teams.rowActionsResend'),
          testId: `${testPrefix}-resend`,
        })]
      : []),
    ...(invitation.canRevoke
      ? [{ label: displayString('page.teams.rowActionsCancelInvite'), onSelect: () => onCancel(row), testId: `${testPrefix}-cancel`, tone: 'danger' as const }]
      : []),
  ];
}

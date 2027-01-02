import { displayString } from '@poolmaster/contract/display-strings';
import { actionOf, copyToClipboard, showToast, type ActionData, type StatedRefusal } from '@/features/shared/ui';
import type { LeagueInvitationDto } from '@/lib/api';
import { cancelInviteWrite, resendInviteWrite } from './invitation-writes';
import { inviteUrl } from './invite-url';
import { inviteLabel } from './invite-words';

/** Copies an invite's link, or says the link to copy by hand when the browser refuses. */
async function copyInviteLink(inviteCode: string) {
  const url = inviteUrl(inviteCode);
  showToast(await copyToClipboard(url)
    ? { title: displayString('page.teams.rowActionsInviteLinkCopied'), tone: 'success' }
    : { description: url, title: displayString('page.teams.rowActionsCouldntCopyThe'), tone: 'danger' });
}

/**
 * The "⋯" on an invite's row: copy its link while the link works, send an email invite again with
 * a new link, or cancel it. `refusal` is why no invitation email can be sent now.
 */
export function inviteRowActions(invitation: LeagueInvitationDto, refusal: StatedRefusal | null): ActionData[] {
  const { canAccept, canResend, canRevoke, email, id, inviteCode, leagueId } = invitation;
  const shown = { email: email ?? null, label: inviteLabel(invitation) };
  const testId = `league-waiting-invites-actions-${id}`;
  return [
    ...(canAccept
      ? [actionOf.opens({ label: displayString('page.teams.rowActionsCopyLink'), opens: () => void copyInviteLink(inviteCode), testId: `${testId}-copy` })]
      : []),
    ...(canResend
      ? [actionOf.runs({
          action: { write: resendInviteWrite, request: { path: { id: leagueId, invitationId: id } }, shown },
          label: displayString('page.teams.rowActionsResend'),
          refusal,
          testId: `${testId}-resend`,
        })]
      : []),
    ...(canRevoke
      ? [actionOf.remove({
          action: { write: cancelInviteWrite, request: { path: { id: leagueId, code: inviteCode } }, shown },
          label: displayString('page.teams.rowActionsCancelInvite'),
          testId: `${testId}-cancel`,
        })]
      : []),
  ];
}

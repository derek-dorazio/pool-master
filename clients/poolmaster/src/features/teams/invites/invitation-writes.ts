import { displayString } from '@poolmaster/contract/display-strings';
import { setupGuideReads } from '@/features/leagues/components';
import {
  generateInviteLinkMutation,
  resendLeagueInvitationMutation,
  revokeInviteLinkMutation,
  sendLeagueInvitationsMutation,
  type SendLeagueInvitationsResponse,
} from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import type { ToastMessage } from '@/lib/toast-store';
import { leagueInvitationReads } from '../use-league-invitations-query';
import { teamOwnerInvitationReads } from '../use-team-owner-invitations-query';

/** What the words about one invite need: the address it was sent to, and what its row is called. */
type InviteShown = { email: string | null; label: string };

/** One emailed invite is named and several are counted; one made with no email sent is not called sent. */
function sentToast({ sent }: SendLeagueInvitationsResponse): ToastMessage {
  const emailed = sent.filter(({ emailSkipReason }) => emailSkipReason === null);
  if (emailed.length === 0) return { title: displayString('page.teams.inviteNoneEmailed') };
  const [only] = emailed;
  return {
    title: emailed.length === 1 && only.email
      ? displayString('page.teams.inviteSent', { email: only.email })
      : displayString('page.teams.inviteSentCount', { count: emailed.length }),
    tone: 'success',
  };
}

/** Invites one address or many, each with a link of its own by email. */
export const sendInvitesWrite = apiWrite(sendLeagueInvitationsMutation, {
  // Every invitation email counts towards the one limit both lists state.
  invalidates: (_answer, { path }) => [...leagueInvitationReads(path.id), ...teamOwnerInvitationReads(path.id), ...setupGuideReads(path.id)],
  saved: sentToast,
  refused: { fallback: displayString('page.teams.invitePeopleWeCouldNot') },
  log: { feature: 'league-invitations', action: 'leagueInvitations.send' },
});

/** Makes the league a new join link, which the page then shows. Links made before it keep working. */
export const newJoinLinkWrite = apiWrite(generateInviteLinkMutation, {
  invalidates: (_answer, { path }) => [...leagueInvitationReads(path.id), ...setupGuideReads(path.id)],
  saved: () => ({ title: displayString('page.teams.joinLinkCreated'), tone: 'success' }),
  refused: { fallback: displayString('page.teams.joinLinkCouldNot') },
  log: { feature: 'league-invitations', action: 'leagueInvitations.joinLink.create' },
});

/** Sends an email invite again with a new link; the old link stops working. */
export const resendInviteWrite = apiWrite(resendLeagueInvitationMutation, {
  // A resend counts towards the one limit both lists state.
  invalidates: (_answer, { path }) => [...leagueInvitationReads(path.id), ...teamOwnerInvitationReads(path.id)],
  // A refused resend usually means the invite was answered or cancelled elsewhere, so its row should go.
  rereadsWhenRefused: ({ path }) => leagueInvitationReads(path.id),
  saved: (_answer, _request, { label }: InviteShown) => ({
    description: displayString('page.teams.rowActionsTheOldLink'),
    title: displayString('page.teams.rowResent', { email: label }),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.teams.rowActionsWeCouldNot') },
  log: { feature: 'league-invitations', action: 'leagueInvitations.resend' },
});

/** Cancels an email invite or a join link, after asking: its link stops working. */
export const cancelInviteWrite = apiWrite(revokeInviteLinkMutation, {
  invalidates: (_answer, { path }) => leagueInvitationReads(path.id),
  // A refused cancel usually means the invite was answered or cancelled elsewhere, so its row should go.
  rereadsWhenRefused: ({ path }) => leagueInvitationReads(path.id),
  asks: {
    title: () => displayString('page.teams.rowActionsCancelThisInvite'),
    sentence: (_request, { email }: InviteShown) => (email === null ? displayString('page.teams.rowActionsTheJoinLink') : displayString('page.teams.rowLinkStops', { email })),
    confirmLabel: displayString('page.teams.rowActionsCancelInvite'),
    cancelLabel: displayString('page.teams.rowActionsKeepIt'),
    tone: 'danger',
  },
  saved: (_answer, _request, { label }) => ({ title: displayString('page.teams.rowCancelled', { email: label }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.rowActionsWeCouldNot2') },
  log: { feature: 'league-invitations', action: 'leagueInvitations.cancel' },
});

import { LeagueRole } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import {
  changeMemberRoleMutation,
  createSquadOwnerInvitationMutation,
  removeSquadOwnerMutation,
  replaceSquadOwnerMutation,
  revokeSquadOwnerInvitationMutation,
} from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { leagueInvitationReads } from '../use-league-invitations-query';
import { teamReads } from '../use-league-squads-query';
import { teamOwnerInvitationReads } from '../use-team-owner-invitations-query';

/**
 * What a change to an owner makes stale. The league context carries the viewer's own role and the
 * league's member count, and both change here: a commissioner may demote themselves, and removing
 * or replacing an owner ends their membership.
 */
function ownerViewReads(leagueId: string) {
  return [
    ...leagueContextReadsOfEveryLeague(),
    ...leagueListReads(),
    ...leagueMemberReads(leagueId),
    ...teamReads(leagueId),
    ...teamOwnerInvitationReads(leagueId),
  ];
}

/** What the words about one owner need: the name their row shows. */
type OwnerShown = { ownerName: string };

/** Invites a co-owner by email. The invitation waits until the link in the email is accepted. */
export const inviteOwnerWrite = apiWrite(createSquadOwnerInvitationMutation, {
  // Nobody joins until they accept. Every invitation email counts towards the one limit both lists state.
  invalidates: (_answer, { path }) => [...teamOwnerInvitationReads(path.id), ...leagueInvitationReads(path.id)],
  saved: (answer) => ({ title: displayString('page.teams.ownersInviteSent', { email: answer.invitation.email }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamPageFallback') },
  log: { feature: 'team-owners', action: 'teamOwner.invite' },
});

/** Takes an owner off the team and the league and invites an address in their place, after asking. */
export const replaceOwnerWrite = apiWrite(replaceSquadOwnerMutation, {
  invalidates: (_answer, { path }) => [...ownerViewReads(path.id), ...leagueInvitationReads(path.id)],
  asks: {
    title: () => displayString('page.teams.ownersReplaceOwner'),
    sentence: ({ body }) => displayString('page.teams.ownerReplaceDesc', { email: body.email }),
    confirmLabel: displayString('page.teams.ownersReplace'),
    tone: 'danger',
  },
  saved: (answer) => ({ title: displayString('page.teams.ownersReplacementSent', { email: answer.invitation.email }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamPageFallback') },
  log: { feature: 'team-owners', action: 'teamOwner.replace' },
});

/** Takes an owner off the team and out of the league, after asking. */
export const removeOwnerWrite = apiWrite(removeSquadOwnerMutation, {
  invalidates: (_answer, { path }) => ownerViewReads(path.id),
  asks: {
    title: () => displayString('page.teams.teamOwnerRemoveOwner'),
    sentence: (_request, { ownerName }: OwnerShown) => displayString('page.teams.ownerRemoveDesc', { owner: ownerName }),
    confirmLabel: displayString('page.teams.teamOwnerRemove'),
    tone: 'danger',
  },
  saved: (answer) => ({ title: displayString('page.teams.ownerRemoved', { owner: answer.membership.user.name }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamOwnerWeCouldNot2') },
  log: { feature: 'team-owners', action: 'teamOwner.remove' },
});

/** Makes an owner a commissioner of the league. */
export const promoteOwnerWrite = apiWrite(changeMemberRoleMutation, {
  invalidates: (_answer, { path }) => ownerViewReads(path.id),
  // The answer is the seat, which names no one, so the row hands over the owner's name.
  saved: (_answer, _request, { ownerName }: OwnerShown) => ({ title: displayString('page.teams.ownerNowCommissioner', { owner: ownerName }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamOwnerWeCouldNot') },
  log: { feature: 'team-owners', action: 'leagueMember.role.promote' },
});

/** Takes the commissioner role from an owner, after asking. */
export const demoteOwnerWrite = apiWrite(changeMemberRoleMutation, {
  invalidates: (_answer, { path }) => ownerViewReads(path.id),
  asks: {
    title: () => displayString('page.teams.teamOwnerRemoveAsCommissioner'),
    sentence: (_request, { ownerName }: OwnerShown) => displayString('page.teams.ownerDemoteDesc', { owner: ownerName }),
    confirmLabel: displayString('page.teams.teamOwnerRemoveAsCommissioner'),
  },
  saved: (_answer, _request, { ownerName }: OwnerShown) => ({ title: displayString('page.teams.ownerNowMember', { owner: ownerName }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamOwnerWeCouldNot') },
  log: { feature: 'team-owners', action: 'leagueMember.role.demote' },
});

/** Revokes an open co-owner invitation, after asking: its link stops working. */
export const revokeOwnerInvitationWrite = apiWrite(revokeSquadOwnerInvitationMutation, {
  invalidates: (_answer, { path }) => teamOwnerInvitationReads(path.id),
  // A refused revoke usually means the invite was answered elsewhere, so the list is read again.
  rereadsWhenRefused: ({ path }) => teamOwnerInvitationReads(path.id),
  asks: {
    title: () => displayString('page.teams.ownerRevokeTitle'),
    sentence: (_request, { email }: { email: string }) => displayString('page.teams.ownerRevokeDesc', { email }),
    confirmLabel: displayString('page.teams.ownersRevoke'),
    tone: 'danger',
  },
  saved: (answer) => ({ title: displayString('page.teams.rowCancelled', { email: answer.invitation.email }), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamPageFallback') },
  log: { feature: 'team-owners', action: 'teamOwnerInvitation.revoke' },
});

/** The role a press asks for, as the write's body. */
export const COMMISSIONER_ROLE = { role: LeagueRole.COMMISSIONER } as const;
export const MEMBER_ROLE = { role: LeagueRole.MEMBER } as const;

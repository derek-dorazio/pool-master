import { InvitationState } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import {
  type SquadDto,
  type TeamOwnerInvitationDto,
  createSquadOwnerInvitationMutation,
  replaceSquadOwnerMutation,
  revokeSquadOwnerInvitationMutation,
} from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { formText } from '@/features/shared/ui/form-text';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';

/** What inviting or replacing an owner makes stale: either can change who is in the league, which the member list and the league context (its member count) show. */
function ownerChangeReads(leagueId: string) {
  return [
    ...leagueContextReadsOfEveryLeague(),
    ...leagueMemberReads(leagueId),
    ...teamOwnerInvitationReads(leagueId),
    ...teamReads(leagueId),
  ];
}

/** Someone who already has an account is seated at once, and the API answers their invitation already accepted. */
function isSeated(invitation: Pick<TeamOwnerInvitationDto, 'status'>): boolean {
  return invitation.status === InvitationState.ACCEPTED;
}

const inviteOwnerWrite = apiWrite(createSquadOwnerInvitationMutation, {
  // An invitee who already has an account joins the league at once.
  invalidates: (_answer, request) => ownerChangeReads(request.path.id),
  saved: (answer) => ({ title: displayString(isSeated(answer.invitation) ? 'page.teams.ownersAdded' : 'page.teams.ownersInviteSent', { email: answer.invitation.email }), tone: 'success' }),
  log: { feature: 'use-my-team-owners', action: 'teamOwner.invite' },
});

const replaceOwnerWrite = apiWrite(replaceSquadOwnerMutation, {
  // The replaced owner leaves the league.
  invalidates: (_answer, request) => ownerChangeReads(request.path.id),
  saved: (answer) => ({ title: displayString(isSeated(answer.invitation) ? 'page.teams.ownersReplacedBy' : 'page.teams.ownersReplacementSent', { email: answer.invitation.email }), tone: 'success' }),
  log: { feature: 'use-my-team-owners', action: 'teamOwner.replace' },
});

const revokeOwnerInvitationWrite = apiWrite(revokeSquadOwnerInvitationMutation, {
  invalidates: (_answer, request) => teamOwnerInvitationReads(request.path.id),
  saved: (answer) => ({ title: displayString('page.teams.rowCancelled', { email: answer.invitation.email }), tone: 'success' }),
  log: { feature: 'use-my-team-owners', action: 'teamOwnerInvitation.revoke' },
});

/**
 * Owner management for the My Team page: the co-owner invite and replace-owner drafts and the
 * three owner writes. Called by the page, not the owners panel, so the drafts and the write
 * results outlive the owners modal closing.
 */
export function useMyTeamOwners({ leagueId }: { leagueId: string }) {
  const [coOwnerEmail, setCoOwnerEmail] = useState('');
  const [replaceTargetUserId, setReplaceTargetUserId] = useState<string | null>(null);
  const [replaceEmail, setReplaceEmail] = useState('');
  const inviteOwner = useWrite(inviteOwnerWrite);
  const replaceOwner = useWrite(replaceOwnerWrite);
  const revokeOwnerInvitation = useWrite(revokeOwnerInvitationWrite);

  /** Invites the co-owner typed in the draft, which stays for another try when it is refused. */
  async function sendOwnerInvite(team: Pick<SquadDto, 'id'>) {
    const outcome = await inviteOwner.run({
      path: { id: leagueId, squadId: team.id },
      body: { email: formText().parse(coOwnerEmail) },
    });
    if (outcome.saved) setCoOwnerEmail('');
  }

  /** Replaces the owner with the email typed in the draft; a refusal keeps the form open. */
  async function sendReplacement(team: Pick<SquadDto, 'id'>, userId: string) {
    const outcome = await replaceOwner.run({
      path: { id: leagueId, squadId: team.id, userId },
      body: { email: formText().parse(replaceEmail) },
    });
    if (outcome.saved) {
      setReplaceTargetUserId(null);
      setReplaceEmail('');
    }
  }

  async function revokeInvitation(invitationId: string) {
    await revokeOwnerInvitation.run({ path: { id: leagueId, invitationId } });
  }

  function resetOwnerForms() {
    setReplaceTargetUserId(null);
    setReplaceEmail('');
    setCoOwnerEmail('');
  }

  return {
    coOwnerEmail,
    setCoOwnerEmail,
    replaceTargetUserId,
    setReplaceTargetUserId,
    replaceEmail,
    setReplaceEmail,
    resetOwnerForms,
    sendOwnerInvite,
    sendReplacement,
    revokeInvitation,
    inviteError: inviteOwner.error,
    replaceError: replaceOwner.error,
    revokeError: revokeOwnerInvitation.error,
    isPending: inviteOwner.isPending || replaceOwner.isPending || revokeOwnerInvitation.isPending,
  };
}

export type MyTeamOwners = ReturnType<typeof useMyTeamOwners>;

import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import {
  type SquadDto,
  createSquadOwnerInvitation,
  replaceSquadOwner,
  revokeSquadOwnerInvitation,
} from '@/lib/api';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { showToast } from '@/features/shared/ui';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReads } from '@/features/leagues/league-cache';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';

/**
 * Owner management for the My Team page: the co-owner invite and replace-owner drafts and the
 * three owner writes. Called by the page, not the owners panel, so the drafts and the write
 * results outlive the owners modal closing.
 */
export function useMyTeamOwners({
  leagueCode,
  leagueId,
  selectedTeam,
}: {
  leagueCode: string;
  leagueId: string;
  selectedTeam: SquadDto | null;
}) {
  const [coOwnerEmail, setCoOwnerEmail] = useState('');
  const [replaceTargetUserId, setReplaceTargetUserId] = useState<string | null>(null);
  const [replaceEmail, setReplaceEmail] = useState('');

  // Both writes below can change who is in the league, which the member list and the league
  // context (its member count) show.
  const ownerChangeKeys = [
    ...leagueContextReads(leagueCode),
    ...leagueMemberReads(leagueId),
    ...teamOwnerInvitationReads(leagueId),
    ...teamReads(leagueId),
  ];

  const createOwnerInvitationMutation = useInvalidatingMutation({
    mutationFn: async (email: string) => {
      const squadId = selectedTeam?.id;
      if (!squadId) {
        throw new Error(displayString('page.teams.myTeamCreateYourTeam'));
      }

      const response = await createSquadOwnerInvitation({
        path: { id: leagueId, squadId },
        body: { email },
      });

      return response.data.invitation;
    },
    onSuccess: (_invitation, email) => {
      setCoOwnerEmail('');
      showToast({ title: displayString('page.teams.ownersInviteSent', { email }), tone: 'success' });
    },
    // An invitee who already has an account joins the league at once.
    invalidates: ownerChangeKeys,
  });

  const replaceOwnerMutation = useInvalidatingMutation({
    mutationFn: async ({ userId, email }: { userId: string; email: string }) => {
      const squadId = selectedTeam?.id;
      if (!squadId) {
        throw new Error(displayString('page.teams.myTeamCreateYourTeam2'));
      }

      const response = await replaceSquadOwner({
        path: { id: leagueId, squadId, userId },
        body: { email },
      });

      return response.data.invitation;
    },
    onSuccess: () => {
      setReplaceTargetUserId(null);
      setReplaceEmail('');
    },
    // The replaced owner leaves the league.
    invalidates: ownerChangeKeys,
  });

  const revokeOwnerInvitationMutation = useInvalidatingMutation({
    mutationFn: async (invitationId: string) => {
      const response = await revokeSquadOwnerInvitation({
        path: { id: leagueId, invitationId },
      });

      return response.data.invitation;
    },
    invalidates: teamOwnerInvitationReads(leagueId),
  });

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
    createOwnerInvitationMutation,
    replaceOwnerMutation,
    revokeOwnerInvitationMutation,
    isPending:
      createOwnerInvitationMutation.isPending
      || replaceOwnerMutation.isPending
      || revokeOwnerInvitationMutation.isPending,
  };
}

export type MyTeamOwners = ReturnType<typeof useMyTeamOwners>;

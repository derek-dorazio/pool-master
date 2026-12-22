import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadDto } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-context';
import { Notice, SectionCard } from '@/features/shared/ui';
import { MyTeamOwnersPanel } from './my-team-owners-panel';
import { getActiveOwners } from './team-directory';
import { useTeamOwnerInvitationsQuery } from './use-team-owner-invitations-query';
import type { MyTeamOwners } from './use-my-team-owners';
import { SquadStatus } from '@poolmaster/contract';

/**
 * A team's Owners section, the same on My team and on Commissioner tools › Manage team: the
 * co-owner invite, the owners with their actions, pending invites, and replace owner.
 */
export function TeamOwnersSection({
  canManageAnyTeam,
  isBusy,
  isInactiveLeague,
  leagueCode,
  leagueId,
  owners,
  team,
  testId,
}: {
  /** Whether the viewer is a commissioner or root admin, who may change owners' league roles. */
  canManageAnyTeam: boolean;
  isBusy: boolean;
  isInactiveLeague: boolean;
  leagueCode: string;
  leagueId: string;
  owners: MyTeamOwners;
  team: SquadDto;
  testId: string;
}) {
  const auth = useAuth();
  const invitationsQuery = useTeamOwnerInvitationsQuery(leagueId);
  const activeMembers = getActiveOwners(team);
  // poolmaster-allow-list-lookup: one league's co-owner invitations, one cached read shared by every team on the page
  const teamOwnerInvitations = (invitationsQuery.data ?? []).filter((invitation) => invitation.squadId === team.id);

  return (
    <SectionCard bare testId={testId} title={displayString('page.teams.teamOwnersOwners')}>
      {invitationsQuery.isError ? (
        <Notice
          data-testid={`${testId}-invitations-error`}
          title={displayString('page.teams.teamOwnersOwnerInvitationsAre')}
          tone="warning"
        >
          {displayString('page.teams.ownersInvitesUnavailable', { team: team.name })}
        </Notice>
      ) : null}
      <MyTeamOwnersPanel
        activeMembers={activeMembers}
        canManageAnyTeam={canManageAnyTeam}
        isBusy={isBusy}
        isInactiveLeague={isInactiveLeague}
        isInactiveTeam={team.status !== SquadStatus.ACTIVE}
        leagueCode={leagueCode}
        leagueId={leagueId}
        owners={owners}
        selectedTeam={team}
        teamOwnerInvitations={teamOwnerInvitations}
        viewerUserId={auth.user?.id}
      />
    </SectionCard>
  );
}

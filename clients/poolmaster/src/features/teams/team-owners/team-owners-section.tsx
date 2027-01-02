import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuth } from '@/features/auth/auth-context';
import {
  QueryState,
  RowActionsMenu,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
  SectionStack,
  actionOf,
  refusalOf,
  type StatedRefusal,
} from '@/features/shared/ui';
import type { SquadDto, TeamOwnerInvitationDto } from '@/lib/api';
import { ownerInvitationSendRefusalQueryOptions, teamOwnerInvitationsQueryOptions } from '../use-team-owner-invitations-query';
import { commissionerChip } from './commissioner-chip';
import { InviteOwnerDialog, ReplaceOwnerDialog } from './owner-email-dialog';
import { ownerRowActions } from './owner-row-actions';
import { revokeOwnerInvitationWrite } from './owner-writes';

type Owner = SquadDto['members'][number];

/**
 * A team's Owners, the same on My team and on Commissioner tools › Manage team: its owners, each
 * with a "⋯", then its co-owner invitations, with Invite an owner in the title.
 */
export function TeamOwnersSection({
  leagueId,
  managesLeague,
  leagueRefusal,
  teamRefusal,
  team,
  testId,
}: {
  leagueId: string;
  /** Whether the viewer is a commissioner or root admin, who may change owners' league roles. */
  managesLeague: boolean;
  /** Why the league takes no changes now. */
  leagueRefusal: StatedRefusal | null;
  /** Why the team takes no invitation or replacement now. */
  teamRefusal: StatedRefusal | null;
  team: SquadDto;
  testId: string;
}) {
  const auth = useAuth();
  const [isInviting, setIsInviting] = useState(false);
  const [replacing, setReplacing] = useState<Owner | null>(null);
  const { data: sendRefusal = null } = useQuery(ownerInvitationSendRefusalQueryOptions(leagueId));
  const refusal = leagueRefusal ?? teamRefusal ?? refusalOf('InvitationSendRefusal', sendRefusal);
  const dialog = { leagueId, refusal, squadId: team.id, teamName: team.name };

  return (
    <SectionCard
      testId={testId}
      title={displayString('page.teams.teamOwnersOwners')}
      trailing={[actionOf.create({ label: displayString('page.teams.ownersInviteAnOwner'), opens: () => setIsInviting(true), refusal, testId: `${testId}-invite` })]}
    >
      <SectionStack>
        {team.members.length ? (
          <SectionRows>
            {team.members.map((owner) => (
              <SectionRow
                aside={(
                  <RowActionsMenu
                    actions={ownerRowActions({
                      leagueId,
                      leagueRefusal,
                      managesLeague,
                      onReplace: owner.userId === auth.user?.id ? null : () => setReplacing(owner),
                      owner,
                      replaceRefusal: refusal,
                      squadId: team.id,
                    })}
                    label={displayString('page.shared.rowActionsFor', { name: owner.user.name })}
                    testId={`team-owner-actions-${owner.userId}`}
                  />
                )}
                key={owner.id}
                name={owner.user.name}
                nameAddon={commissionerChip(owner.leagueRole)}
                testId={`team-owner-${owner.userId}`}
              />
            ))}
          </SectionRows>
        ) : (
          <SectionEmpty>{displayString('page.teams.teamNoOwners', { team: team.name })}</SectionEmpty>
        )}
        <OwnerInvitations leagueId={leagueId} team={team} testId={`${testId}-invitations`} />
      </SectionStack>
      {isInviting ? <InviteOwnerDialog {...dialog} onClose={() => setIsInviting(false)} /> : null}
      {replacing ? <ReplaceOwnerDialog {...dialog} onClose={() => setReplacing(null)} ownerName={replacing.user.name} userId={replacing.userId} /> : null}
    </SectionCard>
  );
}

/**
 * The team's open co-owner invitations; nothing while it has none. Open is the API's answer: the
 * ones it says can still be revoked. The owners stand when these cannot be read.
 */
function OwnerInvitations({ leagueId, team, testId }: { leagueId: string; team: SquadDto; testId: string }) {
  const query = useQuery(teamOwnerInvitationsQueryOptions(leagueId));
  return (
    <QueryState
      error={displayString('page.teams.ownersInvitesUnavailable', { team: team.name })}
      loading={displayString('page.teams.ownersLoadingInvites')}
      query={query}
      rows={1}
      testId={testId}
    >
      {(invitations) => <InvitationRows invitations={invitations.filter((invitation) => invitation.squadId === team.id && invitation.canRevoke)} />}
    </QueryState>
  );
}

function InvitationRows({ invitations }: { invitations: readonly TeamOwnerInvitationDto[] }) {
  if (!invitations.length) return null;
  return (
    <SectionRows testId="team-owner-invitations">
      {invitations.map((invitation) => (
        <SectionRow
          actions={[actionOf.remove({
            action: { write: revokeOwnerInvitationWrite, request: { path: { id: invitation.leagueId, invitationId: invitation.id } }, shown: { email: invitation.email } },
            label: displayString('page.teams.ownersRevoke'),
            testId: `team-owner-invitation-revoke-${invitation.id}`,
          })]}
          facts={`${enumLabel('InvitationState', invitation.status)}${invitation.replacementForUserId ? displayString('page.teams.ownersReplacementInvite') : ''}`}
          key={invitation.id}
          name={invitation.email}
          testId={`team-owner-invitation-${invitation.id}`}
        />
      ))}
    </SectionRows>
  );
}

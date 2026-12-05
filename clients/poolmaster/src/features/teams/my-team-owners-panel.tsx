import { InvitationState, LeagueRole } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import type { SquadDto, TeamOwnerInvitationDto } from '@/lib/api';
import { Notice, Button, Heading, Input, StatusBadge, Text, Tile } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { TeamOwnerActionMenu } from './team-owner-action-menu';
import { type TeamMember, teamPageFallbackError } from './my-team-shared';
import type { MyTeamOwners } from './use-my-team-owners';

/** Co-owner invites, the active owner list, pending invites, and replace owner. */
export function MyTeamOwnersPanel({
  owners,
  selectedTeam,
  activeMembers,
  teamOwnerInvitations,
  leagueCode,
  leagueId,
  viewerUserId,
  isInactiveLeague,
  isInactiveTeam,
  isBusy,
  canManageAnyTeam,
}: {
  owners: MyTeamOwners;
  selectedTeam: SquadDto;
  activeMembers: TeamMember[];
  teamOwnerInvitations: TeamOwnerInvitationDto[];
  leagueCode: string;
  leagueId: string;
  viewerUserId: string | undefined;
  isInactiveLeague: boolean;
  isInactiveTeam: boolean;
  isBusy: boolean;
  canManageAnyTeam: boolean;
}) {
  const {
    coOwnerEmail,
    setCoOwnerEmail,
    replaceTargetUserId,
    setReplaceTargetUserId,
    replaceEmail,
    setReplaceEmail,
    createOwnerInvitationMutation,
    replaceOwnerMutation,
    revokeOwnerInvitationMutation,
  } = owners;

  return (
    <div className="space-y-5" data-testid="my-team-owners-panel">
      <Tile>
        <Heading level={4} variant="label">{displayString('page.teams.ownersAddCoOwner')}</Heading>
        <Text as="p" className="mt-2" variant="meta">
          {displayString('page.teams.ownersAddIntro', { team: selectedTeam.name })}
        </Text>
        <div className="mt-4 flex gap-3">
          <Input
            aria-label={displayString('page.teams.ownersCoOwnerEmail')}
            data-testid="my-team-owner-email"
            disabled={isInactiveLeague || isInactiveTeam || isBusy}
            onChange={(event) => setCoOwnerEmail(event.target.value)}
            placeholder={displayString('page.teams.ownersOwnerExampleCom')}
            type="email"
            value={coOwnerEmail}
          />
          <Button
            data-testid="my-team-owner-invite"
            disabled={isInactiveLeague || isInactiveTeam || isBusy || !coOwnerEmail.trim()}
            onClick={() =>
              void createOwnerInvitationMutation.mutateAsync(coOwnerEmail.trim()).catch(() => undefined)}
          >
            {displayString('page.teams.ownersInvite')}
          </Button>
        </div>
        {createOwnerInvitationMutation.isError ? (
          <Notice className="mt-3" tone="danger">{extractErrorMessage(createOwnerInvitationMutation.error, { fallback: teamPageFallbackError() })}</Notice>
        ) : null}
      </Tile>

      <div className="space-y-3">
        {activeMembers.length === 0 ? (
          <Text as="p" variant="meta">
            {displayString('page.teams.ownersNoActive', { team: selectedTeam.name })}
          </Text>
        ) : (
          activeMembers.map((member: TeamMember) => (
            <Tile
              className="flex items-center justify-between gap-4"
              data-testid={`my-team-member-${member.userId}`}
              key={member.id}
            >
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <Text data-testid={`my-team-member-name-${member.userId}`} size="inherit" variant="strong">
                    {member.user.name}
                  </Text>
                  <StatusBadge>{displayString('page.teams.ownersActiveOwner')}</StatusBadge>
                  {member.leagueRole ? (
                    <StatusBadge>
                      {member.leagueRole === LeagueRole.COMMISSIONER ? displayString('page.teams.manageTeamsCommissioner') : displayString('page.teams.ownersMember')}
                    </StatusBadge>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <TeamOwnerActionMenu
                  activeOwnerCount={activeMembers.length}
                  canManageLeagueRole={canManageAnyTeam}
                  leagueCode={leagueCode}
                  leagueId={leagueId}
                  ownerName={member.user.name}
                  ownerRole={member.leagueRole}
                  ownerUserId={member.userId}
                  teamId={selectedTeam.id}
                />
                {member.userId !== viewerUserId ? (
                  <Button
                    data-testid={`my-team-open-replace-${member.userId}`}
                    disabled={isInactiveLeague || isInactiveTeam || isBusy}
                    onClick={() => {
                      setReplaceTargetUserId((current) => current === member.userId ? null : member.userId);
                      setReplaceEmail('');
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    {displayString('page.teams.ownersReplaceOwner')}
                  </Button>
                ) : null}
              </div>
            </Tile>
          ))
        )}
      </div>

      {teamOwnerInvitations.length ? (
        <Tile>
          <Heading level={4} variant="label">{displayString('page.teams.ownersPendingOwnerInvites')}</Heading>
          <div className="mt-4 space-y-3">
            {teamOwnerInvitations.map((invitation) => (
              <Tile
                className="flex flex-wrap items-center justify-between gap-3"
                data-testid={`my-team-owner-invitation-${invitation.id}`}
                key={invitation.id}
              >
                <div>
                  <Text as="div" size="inherit" variant="strong">{invitation.email}</Text>
                  <Text as="div" variant="meta">
                    {enumLabel('InvitationState', invitation.status)}
                    {invitation.replacementForUserId ? displayString('page.teams.ownersReplacementInvite') : ''}
                  </Text>
                </div>
                {invitation.status === InvitationState.PENDING ? (
                  <Button
                    data-testid={`my-team-revoke-owner-invitation-${invitation.id}`}
                    disabled={isInactiveLeague || isInactiveTeam || isBusy}
                    onClick={() =>
                      void revokeOwnerInvitationMutation.mutateAsync(invitation.id).catch(() => undefined)}
                    size="sm"
                    variant="secondary"
                  >
                    {displayString('page.teams.ownersRevoke')}
                  </Button>
                ) : null}
              </Tile>
            ))}
          </div>
        </Tile>
      ) : null}

      {replaceTargetUserId ? (
        <Tile>
          <Heading level={4} variant="label">{displayString('page.teams.ownersReplaceOwner')}</Heading>
          <Text as="p" className="mt-2" variant="meta">
            {displayString('page.teams.ownersReplaceIntro', { team: selectedTeam.name })}
          </Text>
          <div className="mt-4 flex gap-3">
            <Input
              aria-label={displayString('page.teams.ownersReplacementOwnerEmail')}
              data-testid="my-team-replace-email"
              disabled={isInactiveLeague || isInactiveTeam || isBusy}
              onChange={(event) => setReplaceEmail(event.target.value)}
              placeholder={displayString('page.teams.ownersReplacementExampleCom')}
              type="email"
              value={replaceEmail}
            />
            <Button
              data-testid="my-team-replace-submit"
              disabled={isInactiveLeague || isInactiveTeam || isBusy || !replaceEmail.trim()}
              onClick={() =>
                void replaceOwnerMutation.mutateAsync({
                  userId: replaceTargetUserId,
                  email: replaceEmail.trim(),
                }).catch(() => undefined)}
            >
              {displayString('page.teams.ownersReplace')}
            </Button>
            <Button
              data-testid="my-team-replace-cancel"
              onClick={() => {
                setReplaceTargetUserId(null);
                setReplaceEmail('');
              }}
              variant="secondary"
            >
              {displayString('page.teams.ownersCancel')}
            </Button>
          </div>
          {replaceOwnerMutation.isError ? (
            <Notice className="mt-3" tone="danger">{extractErrorMessage(replaceOwnerMutation.error, { fallback: teamPageFallbackError() })}</Notice>
          ) : null}
        </Tile>
      ) : null}

      {revokeOwnerInvitationMutation.isError ? (
        <Notice tone="danger">{extractErrorMessage(revokeOwnerInvitationMutation.error, { fallback: teamPageFallbackError() })}</Notice>
      ) : null}
    </div>
  );
}

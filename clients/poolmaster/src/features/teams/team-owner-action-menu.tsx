import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueRole } from '@poolmaster/contract';
import { useState } from 'react';
import { changeMemberRoleMutation, removeSquadOwnerMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import {
  ConfirmDialog,
  LinkButton,
  ReadOnlyDetailModal,
  RowActionsMenu,
  actionOf,
  Text,
} from '@/features/shared/ui';
import { buildLeagueAdminTeamPath } from '@/features/leagues/league-routing';
import { extractErrorMessage } from '@/lib/errors';
import type { TeamMember } from './my-team-shared';
import { teamReads } from './use-league-squads-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';

type ActiveAction = 'promote' | 'demote' | 'remove' | null;

/**
 * What a change to an owner makes stale. The league context carries the viewer's own role and the
 * league's member count, and both change here: a commissioner may demote themselves, and removing
 * an owner ends their membership.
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

const changeOwnerRoleWrite = apiWrite(changeMemberRoleMutation, {
  invalidates: (_answer, request) => ownerViewReads(request.path.id),
  // The answer is the seat, which names no one, so the row hands over the owner's name.
  saved: (answer, _request, shown: { ownerName: string }) => ({
    title: answer.membership.role === LeagueRole.COMMISSIONER
      ? displayString('page.teams.ownerNowCommissioner', { owner: shown.ownerName })
      : displayString('page.teams.ownerNowMember', { owner: shown.ownerName }),
    tone: 'success',
  }),
  log: { feature: 'team-owner-action-menu', action: 'leagueMember.role.change' },
});

const removeOwnerWrite = apiWrite(removeSquadOwnerMutation, {
  invalidates: (_answer, request) => ownerViewReads(request.path.id),
  saved: (answer) => ({ title: displayString('page.teams.ownerRemoved', { owner: answer.membership.user.name }), tone: 'success' }),
  log: { feature: 'team-owner-action-menu', action: 'teamOwner.remove' },
});

export function TeamOwnerActionMenu({
  activeOwnerCount,
  canManageLeagueRole,
  leagueCode,
  leagueId,
  owner,
  teamId,
}: {
  activeOwnerCount: number;
  canManageLeagueRole: boolean;
  leagueCode: string;
  leagueId: string;
  /** The owner row, with the role changes its league seat takes (#3134), as the API answers them. */
  owner: Pick<TeamMember, 'userId' | 'user' | 'canPromote' | 'canDemote'>;
  teamId: string;
}) {
  const ownerName = owner.user.name;
  const ownerUserId = owner.userId;
  const [activeAction, setActiveAction] = useState<ActiveAction>(null);

  // Whether the viewer manages the league is the API's `managesLeague`; which change the seat
  // takes is the owner row's own answer. The menu compares no role.
  const canPromote = canManageLeagueRole && owner.canPromote;
  const canDemote = canManageLeagueRole && owner.canDemote;
  const removeRequiresInactivation = activeOwnerCount <= 1;
  const testPrefix = 'team-home-owner-actions';
  const ownerKey = `${teamId}-${ownerUserId}`;

  const changeRole = useWrite(changeOwnerRoleWrite);
  const removeOwner = useWrite(removeOwnerWrite);

  const roleError = changeRole.error
    ? extractErrorMessage(changeRole.error, { fallback: displayString('page.teams.teamOwnerWeCouldNot') })
    : null;
  const removeError = removeOwner.error
    ? extractErrorMessage(removeOwner.error, { fallback: displayString('page.teams.teamOwnerWeCouldNot2') })
    : null;
  const actionIsPending = changeRole.isPending || removeOwner.isPending;
  const dialogTitle =
    activeAction === 'promote'
      ? displayString('page.teams.teamOwnerMakeCommissioner')
      : activeAction === 'demote'
        ? displayString('page.teams.teamOwnerRemoveAsCommissioner')
        : displayString('page.teams.teamOwnerRemoveOwner');
  const dialogTestId = `${testPrefix}-dialog-${teamId}-${ownerUserId}`;
  const closeDialog = () => {
    // A failure belongs to that attempt; the next opening starts clean.
    setActiveAction(null);
    changeRole.reset();
    removeOwner.reset();
  };
  const confirmAction = async () => {
    const outcome = activeAction === 'remove'
      ? await removeOwner.run({ path: { id: leagueId, squadId: teamId, userId: ownerUserId } })
      : await changeRole.run(
        {
          path: { id: leagueId, userId: ownerUserId },
          body: { role: activeAction === 'promote' ? LeagueRole.COMMISSIONER : LeagueRole.MEMBER },
        },
        { ownerName },
      );
    if (outcome.saved) setActiveAction(null);
  };

  return (
    <>
      <RowActionsMenu
        actions={[
          ...(canPromote
            ? [actionOf.opens({ label: displayString('page.teams.teamOwnerMakeCommissioner'), opens: () => setActiveAction('promote'), testId: `${testPrefix}-promote-${ownerKey}` })]
            : []),
          ...(canDemote
            ? [actionOf.opens({ label: displayString('page.teams.teamOwnerRemoveAsCommissioner'), opens: () => setActiveAction('demote'), testId: `${testPrefix}-demote-${ownerKey}` })]
            : []),
          actionOf.opens({ label: displayString('page.teams.teamOwnerRemoveOwner'), opens: () => setActiveAction('remove'), testId: `${testPrefix}-remove-${ownerKey}`, tone: 'danger' }),
        ]}
        label={displayString('page.shared.rowActionsFor', { name: ownerName })}
        testId={`${testPrefix}-${ownerKey}`}
      />

      {activeAction === 'remove' && removeRequiresInactivation ? (
        <ReadOnlyDetailModal
          detailContent={canManageLeagueRole ? (
            <>
              <Text as="p">
                {displayString('page.teams.ownerOnlyInactivate', { owner: ownerName })}
              </Text>
              <LinkButton
                placement={{ spaceAbove: true }}
                onClick={closeDialog}
                size="sm"
                to={buildLeagueAdminTeamPath(leagueCode, teamId)}
                variant="secondary"
              >
                {displayString('page.teams.teamOwnerOpenTheManage')}
              </LinkButton>
            </>
          ) : (
            <Text as="p">
              {displayString('page.teams.ownerOnlyCantRemove', { owner: ownerName })}
            </Text>
          )}
          onCancel={closeDialog}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          open
          size="sm"
          testId={dialogTestId}
          title={displayString('page.teams.teamOwnerRemoveOwner')}
        />
      ) : (
        <ConfirmDialog
          confirmLabel={activeAction === 'promote' ? displayString('page.teams.teamOwnerMakeCommissioner') : activeAction === 'demote' ? displayString('page.teams.teamOwnerRemoveAsCommissioner') : displayString('page.teams.teamOwnerRemove')}
          confirmTestId={activeAction ? `${testPrefix}-confirm-${activeAction}-${teamId}-${ownerUserId}` : undefined}
          description={
            activeAction === 'promote'
              ? displayString('page.teams.ownerPromoteDesc', { owner: ownerName })
              : activeAction === 'demote'
                ? displayString('page.teams.ownerDemoteDesc', { owner: ownerName })
                // #218: removal also ends their league membership, because a member with no
                // squad is invisible on every surface that lists people in the league.
                : displayString('page.teams.ownerRemoveDesc', { owner: ownerName })
          }
          error={activeAction === 'remove' ? removeError : roleError}
          isPending={actionIsPending}
          onCancel={closeDialog}
          onConfirm={() => void confirmAction()}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          open={activeAction !== null}
          pendingLabel={activeAction === 'remove' ? displayString('page.teams.teamOwnerRemoving') : displayString('page.teams.teamSaving')}
          testId={dialogTestId}
          title={dialogTitle}
          tone={activeAction === 'remove' ? 'danger' : 'default'}
        />
      )}
    </>
  );
}

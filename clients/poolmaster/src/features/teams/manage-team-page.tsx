import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useParams } from 'react-router';
import {
  buildLeagueAdminTeamEditPath,
  buildLeagueAdminTeamsPath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Button,
  LinkButton,
  Notice,
  PageHeader,
  SectionCard,
  SectionRow,
  SectionRows,
} from '@/features/shared/ui';
import { MyTeamLifecycleDialogs, MyTeamLifecycleNotices } from './my-team-lifecycle';
import { TeamAvatar } from './team-avatar';
import type { ActiveTeamDialog } from './my-team-shared';
import { formatOwnerCount } from './team-directory';
import { getTeamIconOption } from './team-icon-catalog';
import { teamLoadState } from './team-load-state';
import { useLeagueSquadQuery } from './use-league-squad-query';
import { useMyTeamLifecycle } from './use-my-team-lifecycle';
import { TeamOwnersSection } from './team-owners-section';
import { useMyTeamOwners } from './use-my-team-owners';
import { SquadStatus, LeagueStatus } from '@poolmaster/contract';

/** Commissioner tools › Teams › one team: its settings, owners and lifecycle. */
export function ManageTeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const teamQuery = useLeagueSquadQuery(leagueId, teamId);
  const team = teamQuery.data ?? null;
  const teamsPath = buildLeagueAdminTeamsPath(leagueCode);

  const [activeDialog, setActiveDialog] = useState<ActiveTeamDialog>(null);
  const owners = useMyTeamOwners({ leagueCode, leagueId, selectedTeam: team });
  const lifecycle = useMyTeamLifecycle({
    afterDeletePath: teamsPath,
    leagueCode,
    leagueId,
    resetOwnerForms: owners.resetOwnerForms,
    selectedTeam: team,
    setActiveDialog,
  });

  if (!league) {
    return null;
  }
  const loadState = teamLoadState({ allMembersPath: teamsPath, query: teamQuery, testId: 'manage-team' });
  if (loadState || !team) {
    return loadState;
  }

  const isInactiveLeague = league.status !== LeagueStatus.ACTIVE;
  const isInactiveTeam = team.status !== SquadStatus.ACTIVE;
  const isBusy = owners.isPending || lifecycle.isPending;
  const iconLabel = getTeamIconOption(team.iconKey).label;

  return (
    <section className="space-y-8" data-testid="manage-team-page">
      <PageHeader
        avatar={<TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />}
        meta={`${formatOwnerCount(team)} · ${isInactiveTeam ? displayString('page.teams.teamNameInactive') : displayString('page.teams.manageTeamActive')}`}
        title={team.name}
        testId="manage-team-identity"
      />

      {isInactiveLeague ? (
        <Notice data-testid="manage-team-league-inactive" tone="warning">
          {displayString('page.teams.manageTeamThisLeagueIs')}
        </Notice>
      ) : isInactiveTeam ? (
        <Notice data-testid="manage-team-inactive" tone="warning">
          {displayString('page.teams.manageTeamInactive', { team: team.name })}
        </Notice>
      ) : null}

      <SectionCard
        trailing={(
          <LinkButton
            data-testid="manage-team-edit"
            isDisabled={isInactiveLeague || isInactiveTeam}
            size="sm"
            to={buildLeagueAdminTeamEditPath(leagueCode, team.id)}
            variant="secondary"
          >
            {displayString('page.teams.manageTeamEdit')}
          </LinkButton>
        )}
        testId="manage-team-general"
        title={displayString('page.teams.manageTeamNameAndIcon')}
      >
        <SectionRows>
          <SectionRow layout="setting" name="Name" value={team.name} />
          <SectionRow layout="setting" name="Icon" value={iconLabel} />
        </SectionRows>
      </SectionCard>

      <TeamOwnersSection
        canManageAnyTeam
        isBusy={isBusy}
        isInactiveLeague={isInactiveLeague}
        leagueCode={leagueCode}
        leagueId={leagueId}
        owners={owners}
        team={team}
        testId="manage-team-owners"
      />

      <MyTeamLifecycleNotices lifecycle={lifecycle} />

      <SectionCard testId="manage-team-danger-zone" tone="danger">
        <SectionRows>
          {isInactiveTeam ? (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  data-testid="manage-team-delete"
                  disabled={!viewer.isRootAdmin || isInactiveLeague || isBusy}
                  onClick={() => setActiveDialog('delete')}
                  variant="danger"
                >
                  {displayString('page.teams.manageTeamDelete', { team: team.name })}
                </Button>
              )}
              facts={viewer.isRootAdmin
                ? displayString('page.teams.manageTeamRemovesForGood', { team: team.name })
                : displayString('page.teams.manageTeamOnlyRootDeletes', { team: team.name })}
              name={displayString('page.teams.manageTeamDelete', { team: team.name })}
            />
          ) : (
            <SectionRow
              layout="action"
              aside={(
                <Button
                  data-testid="manage-team-inactivate"
                  disabled={isInactiveLeague || isBusy}
                  onClick={() => setActiveDialog('inactivate')}
                  variant="danger"
                >
                  {displayString('page.teams.manageTeamInactivate', { team: team.name })}
                </Button>
              )}
              facts={displayString('page.teams.manageTeamInactivateFacts')}
              name={displayString('page.teams.manageTeamInactivate', { team: team.name })}
            />
          )}
        </SectionRows>
      </SectionCard>

      <MyTeamLifecycleDialogs
        activeDialog={activeDialog}
        lifecycle={lifecycle}
        selectedTeam={team}
        setActiveDialog={setActiveDialog}
      />
    </section>
  );
}

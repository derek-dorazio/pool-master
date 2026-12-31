import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueRole, SquadStatus } from '@poolmaster/contract';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import {
  buildLeagueAdminInvitesPath,
  buildLeagueAdminTeamPath,
  buildLeagueTeamHomePath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Chip,
  DataGrid,
  ErrorState,
  LinkButton,
  LoadingState,
  PageHeader,
  RowActionsMenu,
  actionOf,
  type DataGridViews,
} from '@/features/shared/ui';
import { buildTeamDirectoryRows, type TeamDirectoryRow } from './team-directory';
import { teamNameColumn } from './team-name-column';
import { useLeagueSquadsQuery } from './use-league-squads-query';

type ManagedTeamRow = TeamDirectoryRow & { hasCommissioner: boolean };

/** Which teams the list shows. */
const TEAM_VIEWS: DataGridViews<ManagedTeamRow> = {
  label: displayString('page.teams.manageTeamsMembersToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.teams.teamsFilterAll'), testId: 'admin-teams-filter-all', value: 'all', empty: displayString('page.teams.manageTeamsNoOneHas') },
    { label: displayString('page.teams.teamsFilterCommissioners'), testId: 'admin-teams-filter-commissioners', value: 'commissioners' },
    { label: displayString('page.teams.teamsFilterInactive'), testId: 'admin-teams-filter-inactive', value: 'inactive' },
  ],
  shows: (row, view) => view === 'commissioners' ? row.hasCommissioner
    : view === 'inactive' ? row.team.status !== SquadStatus.ACTIVE
      : true,
};

/** Commissioner tools › Teams: every team and its owners; a row opens the team's Manage page. */
export function ManageTeamsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const teamsQuery = useLeagueSquadsQuery(leagueId);

  const rows = useMemo<ManagedTeamRow[]>(
    () => buildTeamDirectoryRows(teamsQuery.data ?? []).map((row) => ({
      ...row,
      hasCommissioner: row.team.members.some((member) => member.leagueRole === LeagueRole.COMMISSIONER),
    })),
    [teamsQuery.data],
  );
  const columns = useMemo<ColumnDef<ManagedTeamRow, string>[]>(
    () => [
      teamNameColumn<ManagedTeamRow>(leagueCode, { link: 'row' }),
      {
        id: 'owners',
        meta: { type: { kind: 'text' } },
        header: displayString('page.teams.teamOwnersOwners'),
        accessorFn: (row) => row.ownerNames,
        cell: ({ getValue, row }) => (
          <div className="flex flex-wrap items-center gap-2">
            <span>{getValue() || displayString('page.teams.manageTeamsNoOwners')}</span>
            {row.original.hasCommissioner ? <Chip>{displayString('page.teams.manageTeamsCommissioner')}</Chip> : null}
          </div>
        ),
      },
    ],
    [leagueCode],
  );

  if (!league) {
    return null;
  }

  return (
    <section className="space-y-6" data-testid="admin-teams-page">
      <PageHeader
        actions={(
          <LinkButton data-testid="admin-teams-invite" to={buildLeagueAdminInvitesPath(leagueCode)}>
            {displayString('page.teams.manageTeamsInviteMembers')}
          </LinkButton>
        )}
        title={displayString('page.teams.manageTeamsMembersAndOwners')}
      />

      {teamsQuery.isLoading ? (
        <LoadingState rows={3} body={displayString('page.teams.manageTeamsLoadingMembers')} testId="admin-teams-loading" />
      ) : teamsQuery.isError ? (
        <ErrorState body={displayString('page.teams.manageTeamsWeCouldnT')} onRetry={() => void teamsQuery.refetch()} title={displayString('page.teams.manageTeamsMembersUnavailable')} />
      ) : (
        <DataGrid
          columns={columns}
          data={rows}
          emptyMessage={displayString('page.teams.manageTeamsNoMembersMatch')}
          rowNoun="page.shared.gridRowTeam"
          getRowId={(row) => row.team.id}
          getRowLink={(row) => buildLeagueAdminTeamPath(leagueCode, row.team.id)}
          rowActions={(row) => (
            <RowActionsMenu
              actions={[actionOf.goes({
                label: displayString('page.teams.manageTeamsViewTeamPage'),
                testId: `admin-team-actions-${row.team.id}-view`,
                to: buildLeagueTeamHomePath(leagueCode, row.team.id),
              })]}
              label={displayString('page.shared.rowActionsFor', { name: row.team.name })}
              testId={`admin-team-actions-${row.team.id}`}
            />
          )}
          rowTestId={(row) => `admin-team-${row.team.id}`}
          search={{ label: displayString('page.teams.manageTeamsFindAMember'), testId: 'admin-teams-search' }}
          showColumnFilters={false}
          tableTestId="admin-teams-table"
          views={TEAM_VIEWS}
        />
      )}
    </section>
  );
}

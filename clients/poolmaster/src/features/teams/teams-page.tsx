import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { DataGrid, ErrorState, Input, LoadingState, PageHeader, Text } from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { buildTeamDirectoryRows, type TeamDirectoryRow } from './team-directory';
import { teamNameColumn } from './team-name-column';
import { useLeagueSquadsQuery } from './use-league-squads-query';


/** Teams: the league's directory of teams and their owners, for every member. */
export function TeamsPage() {
  const logger = getLogger().child({ feature: 'teams-page' });
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { query: leagueQuery, league } = useLeagueContext(leagueCode);
  const teamsQuery = useLeagueSquadsQuery(league?.id ?? '');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    if (!leagueQuery.isError) {
      return;
    }

    logger.warn(
      { action: 'teams.league.failed', data: { leagueCode }, err: leagueQuery.error },
      'Teams page failed to load league detail',
    );
  }, [leagueCode, leagueQuery.error, leagueQuery.isError, logger]);

  const rows = useMemo(() => buildTeamDirectoryRows(teamsQuery.data ?? []), [teamsQuery.data]);
  const columns = useMemo<ColumnDef<TeamDirectoryRow, string>[]>(
    () => [
      teamNameColumn<TeamDirectoryRow>(leagueCode),
      {
        id: 'owners',
        meta: { type: { kind: 'text' } },
        header: displayString('page.teams.teamOwnersOwners'),
        accessorFn: (row) => row.ownerNames,
        cell: ({ getValue }) => getValue() || <Text variant="meta">{displayString('page.teams.manageTeamsNoOwners')}</Text>,
      },
      {
        // A team joins the league with its first owner, so its creation date is the date it joined.
        id: 'joined',
        header: displayString('page.teams.teamsJoined'),
        accessorFn: (row) => row.team.createdAt,
        enableGlobalFilter: false,
        meta: { type: { kind: 'date', direction: 'past' } },
      },
    ],
    [leagueCode],
  );

  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.teams.manageTeamsLoadingMembers') });
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }

  return (
    <section className="space-y-6" data-testid="teams-page">
      <PageHeader
        search={(
          <Input
            aria-label={displayString('page.teams.teamsFindMember')}
            data-testid="teams-search"
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder={displayString('page.teams.teamsFindMember')}
            type="search"
            value={searchTerm}
          />
        )}
        meta={(
          <span data-testid="teams-page-counts">
            {displayString('page.teams.teamsMemberCount', { count: league.memberCount })}
            {teamsQuery.data ? displayString('page.teams.teamsTeamCount', { count: rows.length }) : null}
          </span>
        )}
        testId="teams-page-header"
        title={displayString('page.teams.teamsMembers')}
      />

      {teamsQuery.isLoading ? (
        <LoadingState rows={3} body={displayString('page.teams.manageTeamsLoadingMembers')} testId="teams-page-teams-loading" />
      ) : teamsQuery.isError ? (
        <ErrorState
          body={displayString('page.teams.manageTeamsWeCouldnT')}
          onRetry={() => void teamsQuery.refetch()}
          testId="teams-page-teams-error"
          title={displayString('page.teams.manageTeamsMembersUnavailable')}
        />
      ) : (
        <DataGrid
          columns={columns}
          data={rows}
          emptyMessage={rows.length ? displayString('page.teams.teamsNoMembersMatch') : displayString('page.teams.manageTeamsNoOneHas')}
          getRowId={(row) => row.team.id}
          rowTestId={(row) => `league-team-${row.team.id}`}
          searchTerm={searchTerm}
          showColumnFilters={false}
          tableTestId="teams-table"
        />
      )}
    </section>
  );
}

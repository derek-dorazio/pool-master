import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { buildLeagueTeamHomePath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { ListPage, type DataGridColumns } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { getLogger } from '@/lib/logger';
import { TEAM_STATUS_COLUMN, teamNameColumnOf, teamOwnersColumnOf } from './team-list-columns';
import { leagueSquadsQueryOptions } from './use-league-squads-query';

/** A team joins the league with its first owner, so its creation date is the date it joined. */
const JOINED_COLUMN: DataGridColumns<SquadDto>[number] = {
  id: 'joined',
  header: displayString('page.teams.teamsJoined'),
  accessorFn: ({ createdAt }) => createdAt,
  enableGlobalFilter: false,
  enableColumnFilter: false,
  meta: { type: { kind: 'date', direction: 'past' } },
};

/** Teams: the league's directory of teams and their owners, for every member. */
export function TeamsPage() {
  const logger = getLogger().child({ feature: 'teams-page' });
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { query: leagueQuery, league } = useLeagueContext(leagueCode);

  useEffect(() => {
    if (!leagueQuery.isError) {
      return;
    }

    logger.warn(
      { action: 'teams.league.failed', data: { leagueCode }, err: leagueQuery.error },
      'Teams page failed to load league detail',
    );
  }, [leagueCode, leagueQuery.error, leagueQuery.isError, logger]);

  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.teams.manageTeamsLoadingMembers') });
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }

  return (
    <ListPage<SquadDto>
      columns={[
        teamNameColumnOf((team) => buildLeagueTeamHomePath(leagueCode, team.id)),
        TEAM_STATUS_COLUMN,
        teamOwnersColumnOf(),
        JOINED_COLUMN,
      ]}
      empty={displayString('page.teams.manageTeamsNoOneHas')}
      failed={displayString('page.teams.manageTeamsWeCouldnT')}
      header={{ title: displayString('page.teams.teamsMembers') }}
      loading={displayString('page.teams.manageTeamsLoadingMembers')}
      read={leagueSquadsQueryOptions(league.id)}
      rowNoun="page.shared.gridRowTeam"
      search={displayString('page.teams.manageTeamsFindAMember')}
      testId="teams"
    />
  );
}

import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate } from 'react-router';
import { buildLeagueTeamYearPath } from '@/features/leagues/league-routing';
import { ErrorState, LoadingState, SectionCard, SectionEmpty } from '@/features/shared/ui';
import { useLeagueSquadNamesQuery } from '@/features/teams/use-league-squads-query';
import { useChampionshipsRoute } from './use-championships-route';

/**
 * The Teams tab with no team named opens the viewer's own (#4122). A viewer with no team, such as a
 * root admin, opens the first one the league lists.
 */
export function TeamYearRedirect() {
  const { leagueCode, leagueId, viewer, year } = useChampionshipsRoute();
  const teamsQuery = useLeagueSquadNamesQuery(viewer.mySquadId === null ? leagueId : '');
  const teamId = viewer.mySquadId ?? teamsQuery.data?.at(0)?.id;
  if (teamId !== undefined) {
    return <Navigate replace to={buildLeagueTeamYearPath(leagueCode, year, teamId)} />;
  }
  if (teamsQuery.isError) {
    return <ErrorState body={displayString('page.championships.teamHistoryTeamsFailed')} onRetry={() => void teamsQuery.refetch()} testId="team-history-teams-error" />;
  }
  return teamsQuery.data
    ? (
      <SectionCard title={displayString('page.championships.teamHistoryTab')}>
        <SectionEmpty testId="team-history-no-teams">{displayString('page.championships.teamHistoryNoTeams')}</SectionEmpty>
      </SectionCard>
    )
    : <LoadingState body={displayString('page.championships.teamHistoryLoading')} />;
}

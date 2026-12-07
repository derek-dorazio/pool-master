import { Navigate, useParams } from 'react-router';
import { buildLeagueTeamPath } from '@/features/leagues/league-routing';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { LoadingState } from '@/features/shared/ui';
import { EditTeamForm } from './edit-team-form';
import { useLeagueSquadQuery } from './use-league-squad-query';

/** My team › Edit team: the viewer's own team's name and icon, on one page with one Save. */
export function MyTeamEditPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { query: leagueQuery, league, viewer } = useLeagueContext(leagueCode);
  const teamQuery = useLeagueSquadQuery(league?.id ?? '', viewer.mySquadId);
  const teamPath = buildLeagueTeamPath(leagueCode);

  const leagueContext = useLeagueContextGuard(leagueQuery);
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }
  if (teamQuery.isLoading) {
    return <LoadingState />;
  }

  const team = teamQuery.data;
  // No team or an unloadable team: My team says why. Whether the league takes the change is the
  // API's: an inactive league refuses the save, and the form shows its answer (#2692).
  if (!team) {
    return <Navigate replace to={teamPath} />;
  }

  return <EditTeamForm isViewerOwn key={team.id} leagueCode={leagueCode} leagueId={league.id} returnTo={teamPath} team={team} />;
}

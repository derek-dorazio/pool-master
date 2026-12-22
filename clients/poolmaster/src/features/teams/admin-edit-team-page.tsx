import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { buildLeagueAdminTeamPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { LoadingState } from '@/features/shared/ui';
import { EditTeamForm } from './edit-team-form';
import { useLeagueSquadQuery } from './use-league-squad-query';
import { SquadStatus, LeagueStatus } from '@poolmaster/contract';

/** Commissioner tools › Teams › one team › Edit. */
export function AdminEditTeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const teamQuery = useLeagueSquadQuery(league?.id ?? '', teamId);
  const managePath = buildLeagueAdminTeamPath(leagueCode, teamId);

  if (!league) {
    return null;
  }
  if (teamQuery.isLoading) {
    return <LoadingState body={displayString('page.teams.adminEditLoadingThisMember')} />;
  }

  const team = teamQuery.data;
  // A missing, inactive or read-only team goes back to its page, which says why.
  if (!team || team.status !== SquadStatus.ACTIVE || league.status !== LeagueStatus.ACTIVE) {
    return <Navigate replace to={managePath} />;
  }

  return <EditTeamForm isViewerOwn={false} key={team.id} leagueCode={leagueCode} leagueId={league.id} returnTo={managePath} team={team} />;
}

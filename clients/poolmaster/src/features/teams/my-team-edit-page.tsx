import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { EditTeamPage } from './edit-team-page';

/** My team › Edit team: the viewer's own team. */
export function MyTeamEditPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);
  const teamPath = pathTo('leagueMyTeam', { leagueCode });

  // No team to edit: My team is where one is created.
  if (league && viewer.mySquadId === null) {
    return <Navigate replace to={teamPath} />;
  }

  return (
    <EditTeamPage
      isViewerOwn
      leagueCode={leagueCode}
      returnTo={teamPath}
      squadId={viewer.mySquadId}
      wayBack={{ back: { label: displayString('page.pageNames.leagueMyTeam'), to: teamPath } }}
    />
  );
}

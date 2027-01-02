import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildLeagueAdminTeamPath } from '@/features/leagues/league-routing';
import { EditTeamForm } from './edit-team-form';

/** Commissioner tools › Teams › one team › Edit. */
export function AdminEditTeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  return (
    <EditTeamForm
      isViewerOwn={false}
      leagueCode={leagueCode}
      returnTo={buildLeagueAdminTeamPath(leagueCode, teamId)}
      squadId={teamId}
      wayBack={{
        back: { label: displayString('page.teams.manageTeamAllMembers'), to: pathTo('manageTeams', { leagueCode }) },
        notFound: { title: displayString('page.teams.manageTeamThisMemberIsn'), body: displayString('page.teams.manageTeamTheyMayHave') },
      }}
    />
  );
}

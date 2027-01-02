import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { buildLeagueAdminTeamsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Page, refusalOf } from '@/features/shared/ui';
import { TeamAvatar } from '../team-avatar';
import { TeamOwnersSection } from '../team-owners/team-owners-section';
import { leagueSquadQueryOptions } from '../use-league-squad-query';
import { ManageTeamDetailsSection } from './manage-team-details-section';
import { ManageTeamInactivateSection } from './manage-team-inactivate-section';

/** Commissioner tools › Teams › one team: its name and icon, its owners, and making it inactive. */
export function ManageTeamPage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league, viewer } = useLeagueContext(leagueCode);
  if (!league) return null;
  const leagueRefusal = refusalOf('LeagueChangeRefusal', changeRefusal);

  return (
    <Page
      failed={displayString('page.teams.manageTeamWeCouldnT')}
      header={(team) => ({
        avatar: <TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />,
        facts: [
          { kind: 'text', text: displayString('page.teams.ownerCount', { count: team.memberCount }) },
          { kind: 'status', enumName: 'SquadStatus', value: team.status },
        ],
        title: team.name,
      })}
      loading={displayString('page.teams.adminEditLoadingThisMember')}
      reads={leagueSquadQueryOptions(league.id, teamId)}
      testId="manage-team-page"
      wayBack={{
        back: { label: displayString('page.teams.manageTeamAllMembers'), to: buildLeagueAdminTeamsPath(leagueCode) },
        notFound: { title: displayString('page.teams.manageTeamThisMemberIsn'), body: displayString('page.teams.manageTeamTheyMayHave') },
      }}
    >
      {(team) => {
        const teamRefusal = refusalOf('SquadChangeRefusal', team.changeRefusal);
        return (
          <>
            <ManageTeamDetailsSection leagueCode={leagueCode} refusal={leagueRefusal ?? teamRefusal} team={team} />

            <TeamOwnersSection
              leagueId={league.id}
              leagueRefusal={leagueRefusal}
              managesLeague={viewer.managesLeague}
              team={team}
              teamRefusal={teamRefusal}
              testId="manage-team-owners"
            />

            {/* A team that takes no changes is already inactive: there is nothing left to do to it here. */}
            {team.changeRefusal === null ? <ManageTeamInactivateSection leagueId={league.id} refusal={leagueRefusal} team={team} /> : null}
          </>
        );
      }}
    </Page>
  );
}

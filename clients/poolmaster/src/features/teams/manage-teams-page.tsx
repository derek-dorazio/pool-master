import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import {
  buildLeagueAdminInvitesPath,
  buildLeagueAdminTeamPath,
  buildLeagueTeamHomePath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { ListPage, actionOf, refusalOf, type DataGridColumns, type StatedRefusal } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { TEAM_STATUS_COLUMN, teamNameColumnOf, teamOwnersColumnOf } from './team-list-columns';
import { inactivateTeamWrite } from './team-writes';
import { leagueSquadsQueryOptions } from './use-league-squads-query';

/** Which teams the list shows. An inactive team is one the API says takes no changes. */
const TEAM_VIEWS = {
  label: displayString('page.teams.manageTeamsMembersToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.teams.teamsFilterAll'), testId: 'admin-teams-filter-all', value: 'all', empty: displayString('page.teams.manageTeamsNoOneHas') },
    { label: displayString('page.teams.teamsFilterCommissioners'), testId: 'admin-teams-filter-commissioners', value: 'commissioners', empty: displayString('page.teams.manageTeamsNoMembersMatch') },
    { label: displayString('page.teams.teamsFilterInactive'), testId: 'admin-teams-filter-inactive', value: 'inactive', empty: displayString('page.teams.manageTeamsNoMembersMatch') },
  ],
  shows: (team: SquadDto, view: string) => view === 'commissioners' ? team.hasCommissioner
    : view === 'inactive' ? team.changeRefusal !== null
      : true,
} as const;

const COLUMNS: DataGridColumns<SquadDto> = [
  teamNameColumnOf(),
  TEAM_STATUS_COLUMN,
  teamOwnersColumnOf(({ hasCommissioner }) => (hasCommissioner ? displayString('page.teams.manageTeamsCommissioner') : null)),
];

/** The "⋯" on a team's row: its page as members see it, and inactivating it. */
function teamRowActions(leagueCode: string, team: SquadDto, leagueRefusal: StatedRefusal | null) {
  const testId = `admin-teams-actions-${team.id}`;
  return [
    actionOf.goes({
      label: displayString('page.teams.manageTeamsViewTeamPage'),
      testId: `${testId}-view`,
      to: buildLeagueTeamHomePath(leagueCode, team.id),
    }),
    actionOf.remove({
      action: { write: inactivateTeamWrite, request: { path: { id: team.leagueId, squadId: team.id } }, shown: { teamName: team.name } },
      label: displayString('page.teams.lifecycleInactivate'),
      refusal: leagueRefusal ?? refusalOf('SquadChangeRefusal', team.changeRefusal),
      testId: `${testId}-inactivate`,
    }),
  ];
}

/** Commissioner tools › Teams: every team and its owners; a row opens the team's Manage page. */
export function ManageTeamsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  if (!league) return null;
  const leagueRefusal = refusalOf('LeagueChangeRefusal', changeRefusal);
  return (
    <ListPage<SquadDto>
      columns={COLUMNS}
      failed={displayString('page.teams.manageTeamsWeCouldnT')}
      header={{
        title: displayString('page.teams.manageTeamsMembersAndOwners'),
        actions: [actionOf.goes({
          label: displayString('page.teams.manageTeamsInviteMembers'),
          testId: 'admin-teams-invite',
          to: buildLeagueAdminInvitesPath(leagueCode),
        })],
      }}
      loading={displayString('page.teams.manageTeamsLoadingMembers')}
      read={leagueSquadsQueryOptions(league.id)}
      row={{ to: (team) => buildLeagueAdminTeamPath(leagueCode, team.id) }}
      rowActions={(team) => teamRowActions(leagueCode, team, leagueRefusal)}
      rowName={(team) => team.name}
      rowNoun="page.shared.gridRowTeam"
      search={displayString('page.teams.manageTeamsFindAMember')}
      testId="admin-teams"
      views={TEAM_VIEWS}
    />
  );
}

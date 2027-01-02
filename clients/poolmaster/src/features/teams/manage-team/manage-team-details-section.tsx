import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueAdminTeamEditPath } from '@/features/leagues/league-routing';
import { FactList, SectionCard, actionOf, type StatedRefusal } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { getTeamIconOption } from '../team-icon-catalog';

/** The team's name and icon, with Edit. */
export function ManageTeamDetailsSection({ leagueCode, refusal, team }: { leagueCode: string; refusal: StatedRefusal | null; team: SquadDto }) {
  return (
    <SectionCard
      padded
      testId="manage-team-general"
      title={displayString('page.teams.manageTeamNameAndIcon')}
      trailing={[actionOf.edit({ refusal, testId: 'manage-team-edit', to: buildLeagueAdminTeamEditPath(leagueCode, team.id) })]}
    >
      <FactList
        columns={2}
        facts={[
          { id: 'name', label: displayString('page.teams.manageTeamName'), value: team.name },
          { id: 'icon', label: displayString('page.teams.manageTeamIconLabel'), value: getTeamIconOption(team.iconKey).label },
        ]}
        layout="columns"
      />
    </SectionCard>
  );
}

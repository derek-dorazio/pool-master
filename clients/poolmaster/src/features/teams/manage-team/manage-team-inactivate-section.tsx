import { displayString } from '@poolmaster/contract/display-strings';
import { SectionCard, SectionRow, SectionRows, actionOf, type StatedRefusal } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { inactivateTeamWrite } from '../team-writes';

/** The danger zone: making the team inactive, which asks first. */
export function ManageTeamInactivateSection({ leagueId, refusal, team }: { leagueId: string; refusal: StatedRefusal | null; team: SquadDto }) {
  const name = displayString('page.teams.manageTeamInactivate', { team: team.name });
  return (
    <SectionCard testId="manage-team-danger-zone" tone="danger">
      <SectionRows>
        <SectionRow
          aside={[actionOf.remove({
            action: { write: inactivateTeamWrite, request: { path: { id: leagueId, squadId: team.id } }, shown: { teamName: team.name } },
            label: name,
            refusal,
            testId: 'manage-team-inactivate',
          })]}
          facts={displayString('page.teams.manageTeamInactivateFacts')}
          layout="action"
          name={name}
        />
      </SectionRows>
    </SectionCard>
  );
}

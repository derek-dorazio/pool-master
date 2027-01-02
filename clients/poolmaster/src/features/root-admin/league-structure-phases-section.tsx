import { LeaguePhaseOrder, type LeaguePhase } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import { getSportLeagueStructureOptions, type GetSportLeagueStructureResponse, type SportLeaguePhaseDefinitionDto } from '@/lib/api';
import { competitionCodesText, phaseSlotCount } from './league-structure-rows';

const COLUMNS: DataGridColumns<SportLeaguePhaseDefinitionDto> = [
  {
    accessorKey: 'phase',
    header: displayString('page.rootAdmin.leaguePhasesPhase'),
    meta: {
      info: displayString('page.rootAdmin.leaguePhasesPhaseInfo'),
      type: { kind: 'enum', order: LeaguePhaseOrder, label: (phase) => enumLabel('LeaguePhase', phase as LeaguePhase) },
    },
  },
  {
    accessorKey: 'isSynced',
    header: displayString('page.rootAdmin.leaguePhasesSynced'),
    meta: { info: displayString('page.rootAdmin.leaguePhasesSyncedInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'competitions',
    accessorFn: competitionCodesText,
    header: displayString('page.rootAdmin.leaguePhasesCompetitions'),
    meta: { info: displayString('page.rootAdmin.leaguePhasesCompetitionsInfo'), type: { kind: 'text' } },
  },
  {
    id: 'slots',
    accessorFn: phaseSlotCount,
    header: displayString('page.rootAdmin.leaguePhasesSlots'),
    meta: { info: displayString('page.rootAdmin.leaguePhasesSlotsInfo'), type: { kind: 'number' } },
  },
];

/** The Definitions tab's Phases section (#2002): the league's phases, set by migration, so a row opens nothing. */
export function LeagueStructurePhasesSection({ sportLeagueId }: { sportLeagueId: string }) {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leaguePhasesNone')}
      failed={displayString('page.rootAdmin.leaguePhasesFailed')}
      loading={displayString('page.rootAdmin.leaguePhasesLoading')}
      read={{
        ...getSportLeagueStructureOptions({ path: { sportLeagueId } }),
        select: ({ phases }: GetSportLeagueStructureResponse) => phases,
      }}
      rowNoun="page.shared.gridRowPhase"
      testId="root-admin-league-structure-phases"
      title={displayString('page.rootAdmin.leaguePhasesTitle')}
      urlKey="phases"
    />
  );
}

import { LeaguePhaseOrder, MatchFormatOrder, SlotKindOrder, SlotPairingOrder, type LeaguePhase, type MatchFormat, type SlotKind, type SlotPairing } from '@poolmaster/contract';
import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import { getSportLeagueStructureOptions, type GetSportLeagueStructureResponse } from '@/lib/api';
import { mappingText, periodsText, seriesText, slotRowsOf, type SlotDefinitionRow } from './league-structure-rows';

const COLUMNS: DataGridColumns<SlotDefinitionRow> = [
  {
    id: 'slot',
    accessorFn: slotLabel,
    header: displayString('page.rootAdmin.leagueSlotsSlot'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsSlotInfo'), pinned: 'start', type: { kind: 'name' } },
  },
  {
    accessorKey: 'phase',
    header: displayString('page.rootAdmin.leaguePhasesPhase'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsPhaseInfo'), type: { kind: 'enum', order: LeaguePhaseOrder, label: (phase) => enumLabel('LeaguePhase', phase as LeaguePhase) } },
  },
  {
    accessorKey: 'competitionCode',
    header: displayString('page.rootAdmin.leagueSlotsCompetition'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsCompetitionInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'slotKind',
    header: displayString('page.rootAdmin.leagueSlotsKind'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsKindInfo'), type: { kind: 'enum', order: SlotKindOrder, label: (kind) => enumLabel('SlotKind', kind as SlotKind) } },
  },
  {
    accessorKey: 'key',
    header: displayString('page.rootAdmin.leagueSlotsKey'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsKeyInfo'), type: { kind: 'text' } },
  },
  {
    id: 'series',
    accessorFn: seriesText,
    header: displayString('page.rootAdmin.leagueSlotsSeries'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsSeriesInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'matchFormat',
    header: displayString('page.rootAdmin.leagueSlotsFormat'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsFormatInfo'), type: { kind: 'enum', order: MatchFormatOrder, label: (format) => enumLabel('MatchFormat', format as MatchFormat) } },
  },
  {
    accessorKey: 'canEndTied',
    header: displayString('page.rootAdmin.leagueSlotsCanTie'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsCanTieInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'periods',
    accessorFn: periodsText,
    header: displayString('page.rootAdmin.leagueSlotsPeriods'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsPeriodsInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'pairing',
    header: displayString('page.rootAdmin.leagueSlotsPairing'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsPairingInfo'), type: { kind: 'enum', order: SlotPairingOrder, label: (pairing) => enumLabel('SlotPairing', pairing as SlotPairing) } },
  },
  {
    accessorKey: 'awardsTrophy',
    header: displayString('page.rootAdmin.leagueSlotsTrophy'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsTrophyInfo'), type: { kind: 'boolean' } },
  },
  {
    accessorKey: 'squaresEligible',
    header: displayString('page.rootAdmin.leagueSlotsSquares'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsSquaresInfo'), type: { kind: 'boolean' } },
  },
  {
    accessorKey: 'isNeutralSite',
    header: displayString('page.rootAdmin.leagueSlotsNeutralSite'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsNeutralSiteInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'mappings',
    accessorFn: ({ providerMappings }) => providerMappings.map(mappingText).join(', '),
    header: displayString('page.rootAdmin.leagueSlotsMatchedBy'),
    meta: { info: displayString('page.rootAdmin.leagueSlotsMatchedByInfo'), type: { kind: 'text' } },
  },
];

/** The Definitions tab's Slot definitions section (#2002): every phase's slots in play order, set by migration, so a row opens nothing. */
export function LeagueStructureSlotsSection({ sportLeagueId }: { sportLeagueId: string }) {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leagueSlotsNone')}
      failed={displayString('page.rootAdmin.leagueSlotsFailed')}
      loading={displayString('page.rootAdmin.leagueSlotsLoading')}
      read={{
        ...getSportLeagueStructureOptions({ path: { sportLeagueId } }),
        select: ({ phases }: GetSportLeagueStructureResponse) => slotRowsOf(phases),
      }}
      rowNoun="page.shared.gridRowSlot"
      testId="root-admin-league-structure-slots"
      title={displayString('page.rootAdmin.leagueSlotsTitle')}
      urlKey="slots"
    />
  );
}

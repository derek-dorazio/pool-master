import { LeaguePhaseOrder, MatchFormatOrder, SlotKindOrder, SlotPairingOrder, type LeaguePhase, type MatchFormat, type SlotKind, type SlotPairing } from '@poolmaster/contract';
import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { ListSection, PlainList, ReadOnlyDetailModal, type DataGridColumns } from '@/features/shared/ui';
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

function structureOf(sportLeagueId: string) {
  return getSportLeagueStructureOptions({ path: { sportLeagueId } });
}

/**
 * The Definitions tab's Slot definitions section (#2002): every phase's slots in play order, set by
 * migration; the grid is wider than the screen, so a row opens one slot to read in full.
 */
export function LeagueStructureSlotsSection({ sportLeagueId }: { sportLeagueId: string }) {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leagueSlotsNone')}
      failed={displayString('page.rootAdmin.leagueSlotsFailed')}
      loading={displayString('page.rootAdmin.leagueSlotsLoading')}
      read={{
        ...structureOf(sportLeagueId),
        select: ({ phases }: GetSportLeagueStructureResponse) => slotRowsOf(phases),
      }}
      row={{ dialog: (slotId, close) => <SlotDialog key={slotId} onClose={close} slotId={slotId} sportLeagueId={sportLeagueId} /> }}
      rowNoun="page.shared.gridRowSlot"
      testId="root-admin-league-structure-slots"
      title={displayString('page.rootAdmin.leagueSlotsTitle')}
      urlKey="slots"
    />
  );
}

const yesNo = (value: boolean) => displayString(value ? 'page.shared.factYes' : 'page.shared.factNo');

/** A slot definition to read, with no Edit: migrations own these rows. */
function SlotDialog({ onClose, slotId, sportLeagueId }: { onClose: () => void; slotId: string; sportLeagueId: string }) {
  const { data: slot } = useQuery({
    ...structureOf(sportLeagueId),
    select: ({ phases }) => slotRowsOf(phases).find(({ id }) => id === slotId),
    // The list already holds it, so opening a row does not read the whole structure again.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (slot === undefined) return null;
  return (
    <ReadOnlyDetailModal
      detailContent={slot.providerMappings.length === 0
        ? undefined
        : <PlainList items={slot.providerMappings.map(mappingText)} marker="none" testId="root-admin-league-structure-slot-mappings" />}
      details={[
        { id: 'phase', label: displayString('page.rootAdmin.leaguePhasesPhase'), value: enumLabel('LeaguePhase', slot.phase) },
        { id: 'competition', label: displayString('page.rootAdmin.leagueSlotsCompetition'), value: slot.competitionCode },
        { id: 'kind', label: displayString('page.rootAdmin.leagueSlotsKind'), value: enumLabel('SlotKind', slot.slotKind) },
        { id: 'key', label: displayString('page.rootAdmin.leagueSlotsKey'), value: slot.key },
        { id: 'series', label: displayString('page.rootAdmin.leagueSlotsSeries'), value: seriesText(slot) },
        { id: 'format', label: displayString('page.rootAdmin.leagueSlotsFormat'), value: enumLabel('MatchFormat', slot.matchFormat) },
        { id: 'can-tie', label: displayString('page.rootAdmin.leagueSlotsCanTie'), value: yesNo(slot.canEndTied) },
        { id: 'periods', label: displayString('page.rootAdmin.leagueSlotsPeriods'), value: periodsText(slot) },
        { id: 'pairing', label: displayString('page.rootAdmin.leagueSlotsPairing'), value: enumLabel('SlotPairing', slot.pairing) },
        { id: 'trophy', label: displayString('page.rootAdmin.leagueSlotsTrophy'), value: yesNo(slot.awardsTrophy) },
        { id: 'squares', label: displayString('page.rootAdmin.leagueSlotsSquares'), value: yesNo(slot.squaresEligible) },
        { id: 'neutral-site', label: displayString('page.rootAdmin.leagueSlotsNeutralSite'), value: yesNo(slot.isNeutralSite) },
      ]}
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      open
      size="sm"
      testId="root-admin-league-structure-slot"
      title={slotLabel(slot)}
    />
  );
}

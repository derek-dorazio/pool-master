import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { SeasonSlotStatusOrder, SlotKindOrder, type SeasonSlotStatus, type SlotKind } from '@poolmaster/contract';
import { useState } from 'react';
import { DataGrid, SectionCard, Text } from '@/features/shared/ui';
import type { SportLeagueSeasonSlotDto } from '@/lib/api';
import { useEventPage } from './event-page-context';
import { EventSlotDialog } from './event-slot-dialog';

const columnHelper = createColumnHelper<SportLeagueSeasonSlotDto>();

/** The Slots grid's columns, each explained behind its (i). */
const slotColumns = [
  columnHelper.accessor((slot) => slotLabel(slot), {
    id: 'slot',
    header: 'Slot',
    meta: { info: 'The slot definition it plays: its own name, else the word for its kind. ⤢ opens it.', type: { kind: 'text' } },
    cell: ({ getValue }) => <Text variant="strong">{getValue()}</Text>,
  }),
  columnHelper.accessor('slotKind', {
    header: 'Kind',
    meta: { info: 'What the slot is in its phase.', type: { kind: 'enum', order: SlotKindOrder, label: (kind) => enumLabel('SlotKind', kind as SlotKind) } },
    cell: ({ getValue }) => enumLabel('SlotKind', getValue()),
  }),
  columnHelper.accessor('startsAt', {
    header: 'Starts',
    meta: { info: 'The earliest start of its games, which the event\'s start is. Blank until the sync has matched one.', type: { kind: 'datetime', direction: 'both' } },
  }),
  columnHelper.accessor('endsAt', {
    header: 'Ends',
    meta: { info: 'The latest end of its games, which the event\'s end is. Blank until known.', type: { kind: 'datetime', direction: 'both' } },
  }),
  columnHelper.accessor('status', {
    header: 'Status',
    meta: { info: 'Where the slot is in its Season.', type: { kind: 'enum', order: SeasonSlotStatusOrder, label: (status) => enumLabel('SeasonSlotStatus', status as SeasonSlotStatus) } },
    cell: ({ getValue }) => enumLabel('SeasonSlotStatus', getValue()),
  }),
  columnHelper.accessor('label', {
    header: 'Test label',
    meta: { info: 'A test slot\'s label: QA only, never read or written by the sync. Blank on a synced slot.', type: { kind: 'text' } },
    cell: ({ getValue }) => getValue() ?? '',
  }),
];

/**
 * The Event page's Slots tab (#2004): the Season slots the event covers, in play order, which its
 * dates come from. ⤢ opens one to read, and to choose its tiebreaker game (#2048).
 */
export function EventSlotsTab() {
  const { event } = useEventPage();
  const [openSlotId, setOpenSlotId] = useState<string | null>(null);
  const openSlot = event.slots.find((slot) => slot.id === openSlotId);

  return (
    <SectionCard padded testId="root-admin-event-slots" title="Slots">
      <DataGrid
        columns={slotColumns}
        data={event.slots}
        emptyMessage="This event covers no Season slot yet."
        rowNoun="page.shared.gridRowSlot"
        filterTestIdPrefix="root-admin-event-slots-filter"
        getRowId={(slot) => slot.id}
        openRowDialog={(slot) => setOpenSlotId(slot.id)}
        rowTestId={(slot) => `root-admin-event-slot-${slot.id}`}
        tableTestId="root-admin-event-slots-table"
        urlKey="slots"
      />
      {openSlot ? <EventSlotDialog eventId={event.id} onClose={() => setOpenSlotId(null)} slot={openSlot} /> : null}
    </SectionCard>
  );
}

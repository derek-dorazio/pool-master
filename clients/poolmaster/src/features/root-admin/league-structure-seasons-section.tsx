import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { LeaguePhaseOrder, SeasonSlotStatusOrder, SlotKindOrder, SlotWindowStatusOrder, type LeaguePhase, type SeasonSlotStatus, type SlotKind, type SlotWindowStatus } from '@poolmaster/contract';
import { useState } from 'react';
import { Button, DataGrid, SectionCard, StatusBadge, Text } from '@/features/shared/ui';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { seasonSlotRowsOf, type SeasonSlotRow } from './league-structure-rows';
import { SeasonSlotDialog } from './season-slot-dialog';
import { SeasonSlotGamesDialog } from './season-slot-games-dialog';
import { SeasonSlotSeedsDialog } from './season-slot-seeds-dialog';

const slotColumnHelper = createColumnHelper<SeasonSlotRow>();

/** The Season slots grid's columns, each explained behind its (i). */
function seasonSlotColumns(seasons: readonly SportLeagueSeasonDto[]) {
  const current = seasons.find((season) => season.isCurrent);
  return [
    slotColumnHelper.accessor('seasonId', {
      id: 'season',
      header: 'Season',
      meta: {
        info: 'The Season the slot is played in. Starts filtered to the current Season.',
        type: {
          kind: 'enum',
          values: seasons.map((season) => ({ value: season.id, label: season.name })),
          initial: current === undefined ? undefined : [current.id],
        },
      },
      cell: ({ row }) => row.original.seasonName,
    }),
    slotColumnHelper.accessor('phase', {
      header: 'Phase',
      meta: { info: 'The phase the slot is in.', type: { kind: 'enum', order: LeaguePhaseOrder, label: (phase) => enumLabel('LeaguePhase', phase as LeaguePhase) } },
      cell: ({ getValue }) => enumLabel('LeaguePhase', getValue()),
    }),
    slotColumnHelper.accessor('competitionCode', {
      header: 'Competition',
      meta: { info: 'The competition of its phase the slot is in, by code.', type: { kind: 'text' } },
    }),
    slotColumnHelper.accessor((slot) => slotLabel(slot), {
      id: 'slot',
      header: 'Slot',
      meta: { info: 'The slot definition it plays: its own name, else the word for its kind.', type: { kind: 'text' } },
      cell: ({ getValue, row }) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Text variant="strong">{getValue()}</Text>
          {row.original.needsDates ? <StatusBadge data-testid={`root-admin-league-structure-season-slot-${row.original.id}-needs-dates`} tone="warning">Needs dates</StatusBadge> : null}
        </span>
      ),
    }),
    slotColumnHelper.accessor('slotKind', {
      header: 'Kind',
      meta: { info: 'What the slot is in its phase.', type: { kind: 'enum', order: SlotKindOrder, label: (kind) => enumLabel('SlotKind', kind as SlotKind) } },
      cell: ({ getValue }) => enumLabel('SlotKind', getValue()),
    }),
    slotColumnHelper.accessor('startsAt', {
      header: 'Starts',
      meta: { info: 'The earliest start of its games. Blank until the sync has matched one.', type: { kind: 'datetime', direction: 'both' } },
    }),
    slotColumnHelper.accessor('endsAt', {
      header: 'Ends',
      meta: { info: 'The latest end of its games. Blank until the sync has matched one.', type: { kind: 'datetime', direction: 'both' } },
    }),
    slotColumnHelper.accessor((slot) => slot.window?.startsAt ?? null, {
      id: 'windowStartsAt',
      header: 'Window from',
      meta: { info: 'For a slot its provider places by date window: a game starting at or after this is placed in it, up to Window to. Set as data each Season; blank when it has none.', type: { kind: 'datetime', direction: 'both' } },
    }),
    slotColumnHelper.accessor((slot) => slot.window?.endsAt ?? null, {
      id: 'windowEndsAt',
      header: 'Window to',
      meta: { info: 'A game starting before this, and at or after Window from, is placed in the slot; one starting at this moment is not. Blank when it has no window.', type: { kind: 'datetime', direction: 'both' } },
    }),
    slotColumnHelper.accessor((slot) => slot.window?.status ?? null, {
      id: 'windowStatus',
      header: 'Window',
      meta: { info: 'Tentative: a best guess until the sync places a game between two of the event\'s seeds in it, which confirms it. Blank when it has no window.', type: { kind: 'enum', order: SlotWindowStatusOrder, label: (status) => enumLabel('SlotWindowStatus', status as SlotWindowStatus) } },
      cell: ({ getValue }) => {
        const status = getValue();
        return status === null ? '' : enumLabel('SlotWindowStatus', status);
      },
    }),
    slotColumnHelper.accessor('status', {
      header: 'Status',
      meta: { info: 'Where the slot is in its Season.', type: { kind: 'enum', order: SeasonSlotStatusOrder, label: (status) => enumLabel('SeasonSlotStatus', status as SeasonSlotStatus) } },
      cell: ({ getValue }) => enumLabel('SeasonSlotStatus', getValue()),
    }),
    slotColumnHelper.accessor('label', {
      header: 'Test label',
      meta: { info: 'A test slot\'s label: QA only, never read or written by the sync. Blank on a synced slot.', type: { kind: 'text' } },
      cell: ({ getValue }) => getValue() ?? '',
    }),
  ];
}

/**
 * The Season tab's Season slots section (#2003): every Season's slots in play order, opening on
 * the current Season's. A slot's dates come from its games once the sync matches them; a slot placed
 * by date window shows its window, and a badge while the API says it needs dates (#1924). A slot
 * its provider places by confirmed games (a bowl or a conference title game) has its games
 * confirmed here (#2375).
 */
export function LeagueStructureSeasonSlotsSection({ seasons, sportLeagueId, timeZone }: { seasons: readonly SportLeagueSeasonDto[]; sportLeagueId: string; timeZone: string }) {
  const [seeding, setSeeding] = useState<SeasonSlotRow | null>(null);
  const [confirming, setConfirming] = useState<SeasonSlotRow | null>(null);
  const [openSlotId, setOpenSlotId] = useState<string | null>(null);
  const rows = seasonSlotRowsOf(seasons);
  const openSlot = rows.find((row) => row.id === openSlotId);
  return (
    <SectionCard padded testId="root-admin-league-structure-season-slots" title="Season slots">
      <DataGrid
        columns={seasonSlotColumns(seasons)}
        data={rows}
        emptyMessage="No Season slots for this league."
        rowNoun="page.shared.gridRowSlot"
        filterTestIdPrefix="root-admin-league-structure-season-slots-filter"
        getRowId={(slot) => slot.id}
        openRowDialog={(slot) => setOpenSlotId(slot.id)}
        // A slot with bracket seats (#2053) sets them here, before or after its event exists; a slot
        // placed by confirmed games (#2375) confirms its feed games here.
        rowActions={(slot) => (slot.bracketSeatCount === 0 && !slot.placedByConfirmedGames ? null : (
          <div className="flex gap-2">
            {slot.bracketSeatCount === 0 ? null : (
              <Button data-testid={`root-admin-league-structure-season-slot-${slot.id}-seeds`} onClick={() => setSeeding(slot)} size="sm" variant="secondary">
                Seeds
              </Button>
            )}
            {slot.placedByConfirmedGames ? (
              <Button data-testid={`root-admin-league-structure-season-slot-${slot.id}-games`} onClick={() => setConfirming(slot)} size="sm" variant="secondary">
                Games
              </Button>
            ) : null}
          </div>
        ))}
        rowTestId={(slot) => `root-admin-league-structure-season-slot-${slot.id}`}
        tableTestId="root-admin-league-structure-season-slots-table"
        urlKey="season-slots"
      />
      {seeding === null ? null : <SeasonSlotSeedsDialog onClose={() => setSeeding(null)} slot={seeding} />}
      {openSlot === undefined ? null : <SeasonSlotDialog onClose={() => setOpenSlotId(null)} slot={openSlot} sportLeagueId={sportLeagueId} timeZone={timeZone} />}
      {confirming === null ? null : <SeasonSlotGamesDialog onClose={() => setConfirming(null)} slot={confirming} sportLeagueId={sportLeagueId} />}
    </SectionCard>
  );
}

import { enumLabel, tierLabel } from '@poolmaster/contract/display-strings';
import { SportEventParticipantStatus } from '@poolmaster/contract';
import { createColumnHelper } from '@tanstack/react-table';
import { DataGrid, SectionCard, StatusBadge, Text } from '@/features/shared/ui';
import type { SportEventPlayerFieldRowDto } from '@/lib/api';

const columnHelper = createColumnHelper<SportEventPlayerFieldRowDto>();

const PLAYER_COLUMNS = [
  columnHelper.accessor('name', {
    header: 'Player',
    meta: { info: 'A player of a field team, from the team\'s roster in the event\'s Season. A player off every field team\'s roster says so.', type: { kind: 'text' } },
    cell: ({ row }) => (
      <span className="flex flex-wrap items-center gap-2">
        <Text variant="strong">{row.original.name}</Text>
        {row.original.status === SportEventParticipantStatus.ACTIVE
          ? null
          : <StatusBadge tone="neutral">{enumLabel('SportEventParticipantStatus', row.original.status)}</StatusBadge>}
      </span>
    ),
  }),
  columnHelper.accessor('teamName', {
    header: 'Team',
    meta: { info: 'The field team the player is on.', type: { kind: 'enum' } },
  }),
  columnHelper.accessor('positionCode', {
    header: 'Position',
    meta: { info: 'The player\'s position in the event\'s Season, as the roster sync last read it.', type: { kind: 'enum' } },
  }),
];

/** The tier a player is in in the chosen slot's player set (#2054). */
const TIER_COLUMN = columnHelper.accessor((row) => (row.tierNumber === null ? null : tierLabel(row.tierNumber)), {
  id: 'tier',
  header: 'Tier',
  meta: { info: 'The player\'s tier in the chosen slot\'s player set, which a Clutch Card picks one player a tier from. Blank for a player the set placed in no tier, or before the set is built.', type: { kind: 'enum' } },
});

const PLAYER_COLUMNS_WITH_TIERS = [...PLAYER_COLUMNS, TIER_COLUMN];

/**
 * The Field tab's Players view (#2025): the players of the field teams, in a sport league that
 * offers a Clutch Card, with their team and position, read-only. The team column filters by team.
 * Where the event holds a player set (`showTiers`), each player's tier in the chosen slot's set
 * shows too (#2054).
 */
export function EventPlayerFieldCard({ players, showTiers }: { players: SportEventPlayerFieldRowDto[]; showTiers: boolean }) {
  const activeCount = players.filter((player) => player.status === SportEventParticipantStatus.ACTIVE).length;
  return (
    <SectionCard headingLevel={3} testId="root-admin-event-player-field" title={`Players (${String(activeCount)} active)`}>
      <DataGrid
        columns={showTiers ? PLAYER_COLUMNS_WITH_TIERS : PLAYER_COLUMNS}
        data={players}
        emptyMessage="No players in the field yet."
        rowNoun="page.shared.gridRowPlayer"
        getRowId={(row) => row.sportEventParticipantId}
        rowTestId={(row) => `root-admin-event-player-field-row-${row.sportEventParticipantId}`}
        tableTestId="root-admin-event-player-field-table"
        urlKey="players"
      />
    </SectionCard>
  );
}

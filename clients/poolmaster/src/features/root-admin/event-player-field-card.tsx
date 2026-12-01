import { enumLabel } from '@poolmaster/shared/display-strings';
import { SportEventParticipantStatus } from '@poolmaster/shared/domain';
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

/**
 * The Field tab's Players view (#2025): the players of the field teams, in a sport league that
 * offers a Clutch Card, with their team and position, read-only. The team column filters by team.
 */
export function EventPlayerFieldCard({ players }: { players: SportEventPlayerFieldRowDto[] }) {
  const activeCount = players.filter((player) => player.status === SportEventParticipantStatus.ACTIVE).length;
  return (
    <SectionCard headingLevel={3} testId="root-admin-event-player-field" title={`Players (${String(activeCount)})`}>
      <DataGrid
        columns={PLAYER_COLUMNS}
        data={players}
        emptyMessage="No players in the field yet."
        getRowId={(row) => row.sportEventParticipantId}
        rowTestId={(row) => `root-admin-event-player-field-row-${row.sportEventParticipantId}`}
        tableTestId="root-admin-event-player-field-table"
        urlKey="players"
      />
    </SectionCard>
  );
}

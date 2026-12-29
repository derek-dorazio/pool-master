import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import type { CupProjectedStandingDto, CupStandingRowDto } from '@/lib/api';
import { Text, useDisplayPreferences } from '@/features/shared/ui';
import { describeMovement, formatProjectedStanding } from './cup-view';
import { squadStandingColumns } from './squad-standing-columns';
import { SquadStandingsGrid } from './squad-standings-grid';

const MOVEMENT_TONE = {
  up: 'default',
  down: 'danger',
  none: 'muted',
} as const;

/** How far a squad moved since the latest counted contest. */
function movementColumn(): ColumnDef<CupStandingRowDto, string | number> {
  return {
    id: 'movement',
    header: displayString('page.championships.cupGridMove'),
    // Neither sorted nor searched, so the column reads nothing of its own: the cell draws the row's movement.
    enableGlobalFilter: false,
    enableSorting: false,
    cell: ({ row }) => {
      const movement = describeMovement(row.original.movement);
      return (
        <Text aria-label={movement.description} tone={MOVEMENT_TONE[movement.direction]} variant="caption" weight="bold">
          {movement.label}
        </Text>
      );
    },
  };
}

/**
 * A cup's standings: place, movement since the latest counted contest, squad, points, wins and
 * contests counted, with search and paging (rules/ux-rules.md §12 rule 7). A season that is over
 * shows no movement. A squad opens its
 * points contest by contest. `focusSquadId` marks one squad: the viewer's, or the squad whose page
 * shows it, with a jump to its row. With a projection, a greyed "If it ended now" column shows each squad's place and
 * points if the live contests ended now.
 */
export function CupStandingsGrid({
  focusSquadId,
  projection,
  rows,
  showMovement = true,
  squadPath,
}: {
  focusSquadId: string | null;
  /** Each squad's projected standing, by squad id, once the viewer has asked for it. */
  projection?: ReadonlyMap<string, CupProjectedStandingDto>;
  rows: CupStandingRowDto[];
  showMovement?: boolean;
  squadPath: (squadId: string) => string;
}) {
  const { locale } = useDisplayPreferences();
  const columns = useMemo<ColumnDef<CupStandingRowDto, string | number>[]>(
    () => [
      ...squadStandingColumns<CupStandingRowDto>({
        afterPlace: showMovement ? [movementColumn()] : [],
        focusSquadId,
        locale,
        squadPath,
        testIdPrefix: 'cup',
      }),
      {
        id: 'wins',
        meta: { type: { kind: 'number' } },
        header: displayString('page.championships.cupStandingsWins'),
        accessorFn: (row) => row.wins,
        enableGlobalFilter: false,
      },
      {
        id: 'contests',
        meta: { type: { kind: 'number' } },
        header: displayString('page.championships.cupStandingsContests'),
        accessorFn: (row) => row.contestsCounted,
        enableGlobalFilter: false,
      },
      ...(projection ? [{
        id: 'projected',
        meta: { type: { kind: 'number' as const } },
        header: displayString('page.championships.cupStandingsIfItEnded'),
        accessorFn: (row: CupStandingRowDto) => projection.get(row.squadId)?.position ?? Number.MAX_SAFE_INTEGER,
        enableGlobalFilter: false,
        cell: ({ row }: { row: { original: CupStandingRowDto } }) => {
          const projected = projection.get(row.original.squadId);
          return projected ? (
            <Text data-testid={`cup-projected-${row.original.squadId}`} tone="muted" variant="value" weight="normal">
              {formatProjectedStanding(projected, locale)}
            </Text>
          ) : null;
        },
      }] : []),
    ],
    [focusSquadId, locale, projection, showMovement, squadPath],
  );

  return <SquadStandingsGrid columns={columns} focusSquadId={focusSquadId} rows={rows} testIdPrefix="cup" />;
}

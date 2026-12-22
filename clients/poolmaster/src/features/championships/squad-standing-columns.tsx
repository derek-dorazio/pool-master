import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import type { CupStandingRowDto } from '@/lib/api';
import { formatCupPoints, Text } from '@/features/shared/ui';
import { TeamName } from '@/features/teams/team-name';
import { SquadStatus } from '@poolmaster/contract';

/** A standings row: one squad, placed, with its points. Cup and championship rows both carry these. */
export type SquadStandingRow = Pick<
  CupStandingRowDto,
  'displayPosition' | 'points' | 'position' | 'squadIconKey' | 'squadId' | 'squadStatus' | 'squadName'
>;

export type SquadStandingColumn<Row> = ColumnDef<Row, string | number>;

/**
 * The columns every squad standings grid starts with: Place, the squad (the focused one marked,
 * linked when `squadPath` says where) and Points. A grid's own columns go after them, or
 * between Place and the squad with `afterPlace`.
 */
export function squadStandingColumns<Row extends SquadStandingRow>({
  afterPlace = [],
  focusSquadId,
  locale,
  squadPath,
  testIdPrefix,
}: {
  afterPlace?: SquadStandingColumn<Row>[];
  focusSquadId: string | null;
  /** The viewer's locale, for the points. */
  locale: string;
  squadPath?: (squadId: string) => string;
  /** As the grid's: the squad's link is `<prefix>-standing-squad-<squadId>`. */
  testIdPrefix: string;
}): SquadStandingColumn<Row>[] {
  return [
    {
      id: 'place',
      meta: { type: { kind: 'number' } },
      header: displayString('page.championships.standingColumnsPlace'),
      accessorFn: (row) => row.position,
      enableGlobalFilter: false,
      cell: ({ row }) => <Text variant="value" weight="semibold">{row.original.displayPosition}</Text>,
    },
    pointsColumn<Row>('points-phone', 'phone', locale),
    ...afterPlace,
    {
      id: 'squad',
      meta: { type: { kind: 'text' } },
      header: displayString('page.championships.standingColumnsTeam'),
      accessorFn: (row) => row.squadName,
      cell: ({ row }) => (
        <TeamName
          iconKey={row.original.squadIconKey}
          isActive={row.original.squadStatus === SquadStatus.ACTIVE}
          isMine={row.original.squadId === focusSquadId}
          name={row.original.squadName}
          testId={`${testIdPrefix}-standing-squad-${row.original.squadId}`}
          to={squadPath?.(row.original.squadId)}
        />
      ),
    },
    pointsColumn<Row>('points', 'wide', locale),
  ];
}

/**
 * The Points column, for the screens `screen` names. A phone shows it beside Place (#2699), so it
 * never scrolls away behind a long team name and the finish counts; wider screens after the team.
 */
function pointsColumn<Row extends SquadStandingRow>(id: string, screen: 'wide' | 'phone', locale: string): SquadStandingColumn<Row> {
  return {
    id,
    meta: { type: { kind: 'number' }, screen },
    header: displayString('page.championships.championshipSettingsPoints'),
    accessorFn: (row) => row.points,
    enableGlobalFilter: false,
    cell: ({ row }) => <span className="score-total">{formatCupPoints(row.original.points, locale)}</span>,
  };
}

import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import type { CupStandingRowDto } from '@/lib/api';
import { type DetailFact, formatCupPoints } from '@/features/shared/ui';
import { SquadStatus } from '@poolmaster/contract';

/** A standings row: one squad, placed, with its points. Cup and championship rows both carry these. */
export type SquadStandingRow = Pick<
  CupStandingRowDto,
  'displayPosition' | 'points' | 'position' | 'squadId' | 'squadStatus' | 'squadName'
>;

/** One column of a squad standings grid, over whichever row the grid shows. */
export type SquadStandingColumn<Row> = ColumnDef<Row, string | number>;

/** What the line under a squad's name says of its status: nothing for a squad still playing. */
const STATUS_LINE: Readonly<Record<SquadStatus, DetailFact | null>> = {
  [SquadStatus.ACTIVE]: null,
  [SquadStatus.INACTIVE]: { kind: 'status', enumName: 'SquadStatus', value: SquadStatus.INACTIVE },
};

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
}: {
  afterPlace?: SquadStandingColumn<Row>[];
  focusSquadId: string | null;
  /** The viewer's locale, for the points. */
  locale: string;
  squadPath?: (squadId: string) => string;
}): SquadStandingColumn<Row>[] {
  return [
    {
      id: 'place',
      meta: { type: { kind: 'figure', text: (row) => row.displayPosition } },
      header: displayString('page.championships.standingColumnsPlace'),
      accessorFn: (row) => row.position,
      enableGlobalFilter: false,
    },
    pointsColumn<Row>('points-phone', 'phone', locale),
    ...afterPlace,
    {
      id: 'squad',
      meta: { type: {
        kind: 'name',
        detail: (row) => STATUS_LINE[row.squadStatus],
        isMine: (row) => row.squadId === focusSquadId,
        to: squadPath && ((row) => squadPath(row.squadId)),
      } },
      header: displayString('page.championships.standingColumnsTeam'),
      accessorFn: (row) => row.squadName,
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
    meta: { type: { kind: 'figure', text: (row) => formatCupPoints(row.points, locale) }, screen },
    header: displayString('page.championships.championshipSettingsPoints'),
    accessorFn: (row) => row.points,
    enableGlobalFilter: false,
  };
}

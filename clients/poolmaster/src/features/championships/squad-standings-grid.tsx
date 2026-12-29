import { displayString } from '@poolmaster/contract/display-strings';
import { DataGrid } from '@/features/shared/ui';
import type { SquadStandingColumn, SquadStandingRow } from './squad-standing-columns';

/**
 * A league's squad standings: the scoreboard grid, every squad on it, with search by squad and a
 * jump to the focused squad's row (rules/ux-rules.md §12 rule 7). Without search, as on a squad's
 * own page, there is no jump either: the one row is already there.
 */
export function SquadStandingsGrid<Row extends SquadStandingRow>({
  columns,
  focusSquadId,
  rows,
  searchable = true,
  testIdPrefix,
}: {
  columns: SquadStandingColumn<Row>[];
  focusSquadId: string | null;
  rows: Row[];
  searchable?: boolean;
  /** Names the grid's test ids: `<prefix>-standings` for the table, `<prefix>-standing-<squadId>` per row. */
  testIdPrefix: string;
}) {
  const focusRow = searchable ? rows.find((row) => row.squadId === focusSquadId) : undefined;

  return (
    <DataGrid
      urlKey='standings'
      headerTone="scoreboard"
      columns={columns}
      data={rows}
      emptyMessage={rows.length ? displayString('page.championships.standingsGridNoTeamMatches') : displayString('page.championships.standingsGridNoTeamsIn')}
      rowNoun="page.shared.gridRowTeam"
      getRowId={(row) => row.squadId}
      jumpToRow={focusRow ? { rowId: focusRow.squadId, label: displayString('page.championships.standingsJumpTo', { team: focusRow.squadName }), testId: `${testIdPrefix}-standings-jump` } : undefined}
      rowTestId={(row) => `${testIdPrefix}-standing-${row.squadId}`}
      search={searchable ? { label: displayString('page.championships.standingsGridFindATeam'), testId: `${testIdPrefix}-standings-search` } : undefined}
      showColumnFilters={false}
      tableTestId={`${testIdPrefix}-standings`}
    />
  );
}

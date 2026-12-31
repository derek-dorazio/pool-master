import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import type { ContestEntryStandingSummaryDto } from '@/lib/api';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import type { DataGridPeek } from '@/features/shared/ui';
import type { PeekedEntry } from './use-entry-peek';

/** The columns every contest leaderboard shares (#1277): each names its kind, and the grid draws it. */

/** What a board says once its contest settles, unless it has words of its own. */
export function settledNote(): string {
  return displayString('page.contests.lbSettledNote');
}

/** A board row: one entry, placed, and the squad it belongs to where the board names one. */
export interface BoardRow {
  entryId: string;
  entryName: string;
  displayPosition: string | null;
  position: number | null;
  squadId?: string;
  squadName?: string;
}

/** A summary row (#4097) as the shared columns and pieces read it. */
export function toBoardRow({ displayPosition, id, name, position, squad, standing, totalText }: ContestEntryStandingSummaryDto) {
  return { displayPosition, entryId: id, entryName: name, position, squadId: squad.id, squadName: squad.name, standing, totalText };
}

/** Whether a row is the viewer's on a board of squads' entries: any entry of the viewer's squad. */
export function isMySquadsEntry(mySquadId: string | null) {
  return (row: Pick<BoardRow, 'squadId'>) => mySquadId !== null && row.squadId === mySquadId;
}

/** Place, as the server shows it ("T2" when shared), a dash until the entry is placed. */
export function placeColumn<Row extends BoardRow>(): ColumnDef<Row> {
  return {
    id: 'place',
    header: displayString('page.contests.lbPlace'),
    accessorFn: (row) => row.position,
    // A board keeps the order the API ranked it in.
    enableSorting: false,
    meta: { type: { kind: 'figure', text: (row) => row.displayPosition } },
  };
}

/**
 * The entry: its name, linking to its page, with the (i) that says whose it is (#1564) and the
 * viewer's own marked (`isMine` says which those are). Found by the entry's and team's names.
 * Pinned, so it stays while a wide board scrolls sideways on a phone.
 */
export function entryColumn<Row extends BoardRow>({
  contestId,
  isMine,
  leagueCode,
  peekOf,
}: {
  contestId: string;
  isMine: (row: NoInfer<Row>) => boolean;
  leagueCode: string;
  /** The (i)'s words and card for an entry (`useEntryPeek`). */
  peekOf: (entry: PeekedEntry) => DataGridPeek;
}): ColumnDef<Row> {
  return {
    id: 'entry',
    header: displayString('page.contests.lbEntry'),
    accessorFn: (row) => row.entryName,
    enableSorting: false,
    meta: {
      pinned: 'start',
      type: {
        kind: 'name',
        alsoFoundBy: (row) => row.squadName ?? null,
        isMine,
        peek: ({ entryId, entryName, squadId }) => (squadId ? peekOf({ entryName, squadId, testId: `entry-peek-${entryId}` }) : null),
        to: (row) => buildLeagueContestEntryPath(leagueCode, contestId, row.entryId),
      },
    },
  };
}

/** The total a board ranks by, as the API writes it. */
export function totalColumn<Row extends BoardRow & { totalText: string | null }>(header: string): ColumnDef<Row> {
  return {
    id: 'total',
    header,
    enableSorting: false,
    meta: { type: { kind: 'figure', text: (row) => row.totalText } },
  };
}

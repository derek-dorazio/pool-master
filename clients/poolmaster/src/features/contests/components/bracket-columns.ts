import type { ColumnDef } from '@tanstack/react-table';
import { displayString } from '@poolmaster/contract/display-strings';
import { LeaderboardKind } from '@poolmaster/contract';
import type { ContestEntryStandingSummaryDto } from '@/lib/api';
import type { FactPeek } from '@/features/shared/ui';
import type { PeekedEntry } from '../use-entry-peek';

type BracketStanding = Extract<ContestEntryStandingSummaryDto['standing'], { kind: typeof LeaderboardKind.BRACKET }>;
type BracketRow = Omit<ContestEntryStandingSummaryDto, 'standing'> & { standing: BracketStanding };

/** The board's rows with a bracket's own facts: the API answers a bracket contest's rows with the bracket arm alone. */
export function toBracketRows(entries: readonly ContestEntryStandingSummaryDto[]): BracketRow[] {
  return entries.flatMap(({ standing, ...entry }) => (standing.kind === LeaderboardKind.BRACKET ? [{ ...entry, standing }] : []));
}

/**
 * The bracket's columns (#1753): place, the entry, its champion, ticked once it has won and struck
 * through once out, points and the most it can still reach. The entry is pinned, so it stays while
 * a wide board scrolls sideways on a phone. None sorts: a board keeps the order the API ranked it in.
 */
export function bracketColumns({ entryPath, isMine, peekOf }: {
  entryPath: (entryId: string) => string;
  isMine: (row: BracketRow) => boolean;
  /** The (i)'s words and card for an entry (`useEntryPeek`). */
  peekOf: (entry: PeekedEntry) => FactPeek;
}): ColumnDef<BracketRow>[] {
  return [
    {
      id: 'place',
      header: displayString('page.contests.lbPlace'),
      accessorFn: (row) => row.position,
      enableSorting: false,
      meta: { type: { kind: 'figure', text: (row) => row.displayPosition } },
    },
    {
      id: 'entry',
      header: displayString('page.contests.lbEntry'),
      accessorFn: (row) => row.name,
      enableSorting: false,
      meta: {
        pinned: 'start',
        type: {
          kind: 'name',
          alsoFoundBy: (row) => row.squad.name,
          isMine,
          peek: ({ id, name, squad }) => peekOf({ entryName: name, squadId: squad.id, testId: `entry-peek-${id}` }),
          to: (row) => entryPath(row.id),
        },
      },
    },
    {
      id: 'champion',
      header: displayString('page.contests.boardChampion'),
      accessorFn: (row) => row.standing.champion?.name,
      enableSorting: false,
      meta: { type: { kind: 'team', outcome: (row) => row.standing.champion?.outcome ?? null, seed: (row) => row.standing.champion?.seedNumber ?? null } },
    },
    {
      id: 'total',
      header: displayString('page.contests.boardPts'),
      enableSorting: false,
      meta: { type: { kind: 'figure', text: (row) => row.totalText } },
    },
    {
      id: 'max',
      header: displayString('page.contests.boardMax'),
      accessorFn: (row) => row.standing.maxPossiblePoints,
      enableSorting: false,
      meta: { type: { kind: 'number' } },
    },
  ];
}

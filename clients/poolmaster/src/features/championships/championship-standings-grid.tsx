import { displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipPlaceDto } from '@/lib/api';
import { formatOrdinal, useDisplayPreferences } from '@/features/shared/ui';
import { squadStandingColumns, type SquadStandingColumn } from './squad-standing-columns';
import { SquadStandingsGrid } from './squad-standings-grid';

/**
 * The finish matrix: each squad's place and points, then how many counted contests it finished
 * 1st, 2nd ... 10th in, with search (rules/ux-rules.md §12 rule 7). `focusSquadId`
 * marks one squad: the viewer's, or the squad whose page shows it, with a jump to its row. A count opens the contests
 * behind it (#837): a cell those the squad finished in that place, Played all it placed in. A
 * squad page shows its one row without the search (#872).
 */
export function ChampionshipStandingsGrid({
  contestsPath,
  focusSquadId,
  places,
  rows,
  searchable = true,
}: {
  /** Where the contests behind a count are: a squad's in one place, or with no place all it played. */
  contestsPath: (squadId: string, place: number | null) => string;
  /** The finish matrix's places, as the API sends them (`matrixPlaces`). */
  places: number;
  focusSquadId: string | null;
  rows: ChampionshipPlaceDto[];
  searchable?: boolean;
}) {
  const { locale } = useDisplayPreferences();
  const columns: SquadStandingColumn<ChampionshipPlaceDto>[] = [
    ...squadStandingColumns<ChampionshipPlaceDto>({ focusSquadId, locale }),
    ...Array.from({ length: places }, (_, index): SquadStandingColumn<ChampionshipPlaceDto> => {
      const place = index + 1;
      return {
        id: `finish-${place}`,
        header: formatOrdinal(place),
        accessorFn: (row) => row.finishes[index],
        enableGlobalFilter: false,
        meta: { type: {
          kind: 'count',
          label: (row) => displayString('page.championships.gridShowFinished', { team: row.squadName, place: formatOrdinal(place) }),
          to: (row) => contestsPath(row.squadId, place),
        } },
      };
    }),
    {
      id: 'played',
      header: displayString('page.championships.standingsGridPlayed'),
      accessorFn: (row) => row.played,
      enableGlobalFilter: false,
      meta: { type: {
        kind: 'count',
        label: (row) => displayString('page.championships.gridShowPlayed', { team: row.squadName }),
        to: (row) => contestsPath(row.squadId, null),
      } },
    },
  ];

  return (
    <SquadStandingsGrid
      columns={columns}
      focusSquadId={focusSquadId}
      rows={rows}
      searchable={searchable}
      testIdPrefix="championship"
    />
  );
}

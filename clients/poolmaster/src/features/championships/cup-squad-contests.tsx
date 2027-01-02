import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { CupSquadContestDto, CupSquadPointsDto } from '@/lib/api';
import { DataGrid, FactList, formatCupPoints, useDisplayPreferences } from '@/features/shared/ui';
import type { ColumnDef } from '@tanstack/react-table';

/** Whose points these are and their total, over every counted contest in the order it went final. */
export function CupSquadContests({ leagueCode, squadPoints }: { leagueCode: string; squadPoints: CupSquadPointsDto }) {
  const { locale } = useDisplayPreferences();
  const columns: ColumnDef<CupSquadContestDto, string | number>[] = [
    {
      id: 'contest',
      header: displayString('page.championships.cupSquadGridContest'),
      accessorFn: (row) => row.name,
      enableGlobalFilter: false,
      meta: { type: {
        kind: 'name',
        detail: (row) => (row.completedAt ? { kind: 'date', value: row.completedAt } : null),
      } },
    },
    {
      id: 'finish',
      header: displayString('page.championships.standingColumnsPlace'),
      // A squad with no entry sorts after every place.
      accessorFn: (row) => row.place ?? Number.MAX_SAFE_INTEGER,
      enableGlobalFilter: false,
      meta: { type: {
        kind: 'figure',
        text: (row) => (row.displayPlace
          ? displayString('page.championships.placeOf', { place: row.displayPlace, n: row.rankedEntryCount })
          : displayString('page.championships.cupSquadNoEntry')),
      } },
    },
    {
      id: 'points',
      header: displayString('page.championships.championshipSettingsPoints'),
      accessorFn: (row) => row.points,
      enableGlobalFilter: false,
      meta: { type: { kind: 'figure', text: (row) => formatCupPoints(row.points, locale) } },
    },
  ];

  return (
    <>
      <FactList
        facts={[
          { id: 'team', label: displayString('page.championships.standingColumnsTeam'), testId: 'cup-squad-points-team', value: squadPoints.squadName },
          { id: 'cup', label: displayString('page.championships.pointsRaceCup'), testId: 'cup-squad-points-cup', value: squadPoints.cupName },
          { id: 'total', label: displayString('page.championships.championshipSettingsPoints'), testId: 'cup-squad-points-total', value: displayString('page.championships.cupPoints', { points: formatCupPoints(squadPoints.points, locale) }) },
        ]}
        layout="columns"
      />
      <DataGrid
        columns={columns}
        data={squadPoints.contests}
        emptyMessage={displayString('page.championships.cupSquadNoContestIn')}
        // A crowned cup keeps a contest that has since been deleted; its row opens nothing.
        getRowLink={(row) => (row.contestId === null ? null : pathTo('contest', { leagueCode, contestId: row.contestId }))}
        getRowId={(row) => row.id}
        rowNoun="page.shared.gridRowContest"
        rowTestId={(row) => `cup-squad-contest-${row.id}`}
        showColumnFilters={false}
        tableTestId="cup-squad-contests"
        urlKey="contests"
      />
    </>
  );
}

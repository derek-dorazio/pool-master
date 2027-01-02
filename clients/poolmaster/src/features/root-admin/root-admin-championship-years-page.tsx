import { ChampionshipYearStatusOrder } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { HelpTip, ListPage, type DataGridColumns } from '@/features/shared/ui';
import { listPlatformChampionshipYearsOptions, type ChampionshipYearAdminDto, type ListPlatformChampionshipYearsResponse } from '@/lib/api';
import { ChampionshipYearDialog } from './championship-year-dialog';

const championshipYears = {
  ...listPlatformChampionshipYearsOptions(),
  select: (answer: ListPlatformChampionshipYearsResponse) => answer.championshipYears,
};

const COLUMNS: DataGridColumns<ChampionshipYearAdminDto> = [
  {
    id: 'year',
    accessorFn: ({ year }) => String(year),
    header: displayString('page.rootAdmin.championshipYearsYear'),
    meta: { info: displayString('page.rootAdmin.championshipYearsYearInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'status',
    header: displayString('page.rootAdmin.championshipYearsStatus'),
    meta: {
      info: displayString('page.rootAdmin.championshipYearsStatusInfo'),
      type: { kind: 'status', enumName: 'ChampionshipYearStatus', order: ChampionshipYearStatusOrder },
    },
  },
  {
    accessorKey: 'settlesAt',
    header: displayString('page.rootAdmin.championshipYearsSettles'),
    meta: { info: displayString('page.rootAdmin.championshipYearsSettlesInfo'), type: { kind: 'datetime', direction: 'both' } },
  },
  {
    accessorKey: 'settledAt',
    header: displayString('page.rootAdmin.championshipYearsSettled'),
    meta: { info: displayString('page.rootAdmin.championshipYearsSettledInfo'), type: { kind: 'datetime', direction: 'past' } },
  },
  {
    id: 'waitingOn',
    accessorFn: ({ waitingOn }) => waitingOn.length,
    header: displayString('page.rootAdmin.championshipYearsWaiting'),
    meta: { info: displayString('page.rootAdmin.championshipYearsWaitingInfo'), type: { kind: 'number' } },
  },
];

/**
 * Manage › Sports › Championship years (#2666): the global championship years in one read-only
 * list. A row opens its details, with the contests not final yet that hold it open; the link names
 * the row. The hourly year check settles a year, and nothing here changes one. Root admin, desktop
 * only.
 */
export function RootAdminChampionshipYearsPage() {
  return (
    <ListPage
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.championshipYearsNone')}
      failed={displayString('page.rootAdmin.championshipYearsFailed')}
      header={{
        title: displayString('page.rootAdmin.championshipYearsTitle'),
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.championshipYearsHelpLabel')} testId="root-admin-championship-years-help">
            {displayString('page.rootAdmin.championshipYearsHelp')}
          </HelpTip>
        ),
      }}
      loading={displayString('page.rootAdmin.championshipYearsLoading')}
      read={championshipYears}
      row={{ dialog: (year, close) => <ChampionshipYearDialog key={year} onClose={close} year={year} /> }}
      rowId={({ year }) => String(year)}
      rowNoun="page.shared.gridRowYear"
      testId="root-admin-championship-years"
      urlKey="platformChampionshipYears"
    />
  );
}

import { createColumnHelper } from '@tanstack/react-table';
import { ChampionshipYearStatusOrder, type ChampionshipYearStatus } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import type { ChampionshipYearAdminDto } from '@/lib/api';
import { CONTEST_STATUS_TONES } from '@/features/contests/contest-status';
import {
  DataGrid,
  DetailEditModal,
  formatDateTimeDisplay,
  QueryState,
  SectionCard,
  StatusBadge,
  Text,
  useDisplayPreferences,
  type StatusBadgeProps,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { SportsPageTabs } from './sports-page-tabs';
import { usePlatformChampionshipYearsQuery } from './use-championship-years';
import { ManagePageHeader } from './manage-page-header';

/** The badge colour for each year status: in progress, closing, then final. */
const YEAR_STATUS_TONES: Record<ChampionshipYearStatus, NonNullable<StatusBadgeProps['tone']>> = {
  OPEN: 'active',
  CLOSING: 'warning',
  SETTLED: 'final',
};

const columnHelper = createColumnHelper<ChampionshipYearAdminDto>();

const columns = [
  columnHelper.accessor('year', {
    header: 'Year',
    meta: { info: 'The championship year every league\'s championship and cups count in. Each Season names one. ⤢ opens its details.', type: { kind: 'number' } },
    cell: ({ getValue }) => <Text variant="strong">{getValue()}</Text>,
  }),
  columnHelper.accessor('status', {
    header: 'Status',
    meta: {
      info: 'In progress until its contests are final. Closing while each league\'s year end runs: from then on nothing changes its events or results. Final once every league with a final contest in it has closed it.',
      type: { kind: 'enum', order: ChampionshipYearStatusOrder, label: (status) => enumLabel('ChampionshipYearStatus', status as ChampionshipYearStatus) },
    },
    cell: ({ getValue }) => <StatusBadge tone={YEAR_STATUS_TONES[getValue()]}>{enumLabel('ChampionshipYearStatus', getValue())}</StatusBadge>,
  }),
  columnHelper.accessor('settlesAt', {
    header: 'Settles',
    meta: {
      info: 'When it settles, in your time zone: its latest game end plus that league\'s stat correction window. Blank while a game of it has no end date.',
      type: { kind: 'datetime', direction: 'both' },
    },
  }),
  columnHelper.accessor('settledAt', {
    header: 'Settled',
    meta: { info: 'When the year check settled it and sent each league\'s year in review. Blank while in progress.', type: { kind: 'datetime', direction: 'past' } },
  }),
  columnHelper.accessor((year) => year.waitingOn.length, {
    id: 'waitingOn',
    header: 'Contests not final',
    meta: {
      info: 'How many counted contests of an in-progress year are not final yet. Past the settle date they hold the year open, and a finding names it.',
      type: { kind: 'number' },
    },
  }),
];

/**
 * /manage/sports/championship-years (#2666): the global championship years, read-only. Each row
 * opens its view, listing the contests not final yet. The hourly year check settles a year; nothing
 * here changes one. Root admin, desktop only.
 */
export function RootAdminChampionshipYearsPage() {
  const yearsQuery = usePlatformChampionshipYearsQuery();
  const [viewing, setViewing] = useState<ChampionshipYearAdminDto | null>(null);

  return (
    <section className="space-y-6" data-testid="root-admin-championship-years-page">
      <ManagePageHeader
        help="The years every league's championship and cups count in. The hourly year check settles each year once its contests are final; nothing here changes one."
        helpLabel="About championship years"
        tabs={<SportsPageTabs active="championship-years" />}
        testId="root-admin-championship-years-header"
        title="Championship years"
      />
      <SectionCard padded testId="root-admin-championship-years" title="Championship years">
        <QueryState
          error={extractErrorMessage(yearsQuery.error, { fallback: 'We could not load the championship years right now.' })}
          loading="Loading championship years..."
          query={yearsQuery}
          testId="root-admin-championship-years-state"
        >
          {(years) => (
            <DataGrid
              columns={columns}
              data={years}
              emptyMessage="No championship years yet."
              rowNoun="page.shared.gridRowYear"
              filterTestIdPrefix="root-admin-championship-years-filter"
              getRowId={(year) => String(year.year)}
              openRowDialog={(year) => setViewing(year)}
              rowTestId={(year) => `root-admin-championship-year-${year.year}`}
              tableTestId="root-admin-championship-years-table"
              urlKey="platformChampionshipYears"
            />
          )}
        </QueryState>
      </SectionCard>
      {viewing === null ? null : <ChampionshipYearDialog onClose={() => setViewing(null)} year={viewing} />}
    </section>
  );
}

function ChampionshipYearDialog({ year, onClose }: { year: ChampionshipYearAdminDto; onClose: () => void }) {
  const preferences = useDisplayPreferences();
  const testId = 'root-admin-championship-year-dialog';
  return (
    <DetailEditModal
      facts={[
        { id: 'status', label: 'Status', value: enumLabel('ChampionshipYearStatus', year.status), testId: `${testId}-status` },
        { id: 'settles', label: 'Settles', value: formatDateTimeDisplay(year.settlesAt, preferences, 'Not known yet'), testId: `${testId}-settles` },
        { id: 'settled', label: 'Settled', value: formatDateTimeDisplay(year.settledAt, preferences, 'Not yet'), testId: `${testId}-settled` },
      ]}
      mode="view"
      onCancel={onClose}
      // Always open while shown, so the only change it can ask for is to close.
      onOpenChange={onClose}
      open
      testId={testId}
      title={`Championship year ${year.year}`}
      viewContent={year.waitingOn.length === 0 ? null : (
        <ul className="space-y-1" data-testid={`${testId}-waiting`}>
          {year.waitingOn.map((contest) => (
            <li className="flex items-center justify-between gap-3" data-testid={`${testId}-waiting-${contest.contestId}`} key={contest.contestId}>
              <span>
                <Text as="span" variant="strong">{contest.name}</Text>
                <Text as="span" tone="muted">{` · ${contest.leagueName}`}</Text>
              </span>
              <StatusBadge tone={CONTEST_STATUS_TONES[contest.status]}>{enumLabel('ContestStatus', contest.status)}</StatusBadge>
            </li>
          ))}
        </ul>
      )}
    />
  );
}

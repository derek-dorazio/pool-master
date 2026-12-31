import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { ContestStatus, formatContestTypeName, LeagueStatus } from '@poolmaster/contract';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import {
  buildLeagueAdminContestCreatePath,
  buildLeagueAdminContestPath,
  buildLeagueContestTypesPath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Chip,
  CreateButton,
  DataGrid,
  DateDisplay,
  EmptyState,
  EnumBadge,
  ErrorState,
  LinkButton,
  LoadingState,
  PageHeader,
  refetchFailed,
  formatNumber,
  useAddressChoice,
  useDisplayPreferences,
  useListView,
  yearPickerProps,
  type ListViews,
} from '@/features/shared/ui';
import { FinishedContestRowActions, ManageContestsRowActions } from './manage-contests-row-actions';
import {
  useContestFinishedYearsQuery,
  useLeagueContestsQuery,
  useLeagueFinishedContestsQuery,
} from './use-league-contests-query';

type ContestFilter = 'active' | 'history';

/** The current contests, or the finished ones, a season at a time: two different reads. */
const CONTEST_VIEWS: ListViews<ContestFilter> = {
  label: displayString('page.contests.contestsToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.contests.contestsActive'), testId: 'manage-contests-filter-active', value: 'active', empty: displayString('page.contests.contestsNoneActive') },
    { label: displayString('page.contests.contestsHistory'), testId: 'manage-contests-filter-history', value: 'history', empty: displayString('page.contests.contestsNoneFinished') },
  ],
};

/** History's season, kept in the link so it survives a reload or a shared link. */
const HISTORY_YEAR_PARAM = 'year';

/** A contest in setup, open or live, as the league's list of current contests answers it. */
interface CurrentRow {
  view: 'active';
  contest: ContestSummaryDto;
}

/** A finished contest, as its championship year lists it. */
interface FinishedRow {
  view: 'history';
  contest: FinishedContestDto;
}

type ContestRow = CurrentRow | FinishedRow;

/** The contest a row opens: none once a closed year's contest is gone. */
function contestIdOf(row: ContestRow): string | null {
  return row.view === 'history' ? row.contest.contestId : row.contest.id;
}

/**
 * What the Event column shows and searches by: what a current contest is played on, as the API
 * names it (`eventName`: its event, or its Season when it covers several), and a finished one's
 * sports league.
 */
function eventOf(row: ContestRow): string {
  if (row.view === 'history') return row.contest.sportLeagueName;
  return row.contest.eventName === null ? displayString('page.contests.contestsNoEvent') : eventNameLabel(row.contest.eventName);
}

/** What a contest is on, over what its date is and the date. */
function OnAndWhen({ on, when, date }: { on: string; when: string; date: string }) {
  return (
    <div>
      <div>{on}</div>
      <div className="text-xs text-muted-foreground">
        {when} <DateDisplay tone="inherit" value={date} />
      </div>
    </div>
  );
}

/**
 * What a current contest is played on with when its entries close (Open) or when it starts (Set up,
 * Live), as its row answers them; a finished one's sports league and when it went final. Each of a
 * current contest's events is on its own page (#3980).
 */
function OnCell({ row }: { row: ContestRow }) {
  if (row.view === 'history') {
    return <OnAndWhen date={row.contest.completedAt} on={row.contest.sportLeagueName} when={displayString('page.contests.contestsFinished')} />;
  }
  const { contest } = row;
  const isOpen = contest.status === ContestStatus.OPEN;
  const date = isOpen ? contest.locksAt : contest.startsAt;
  if (date === null) {
    return <span>{eventOf(row)}</span>;
  }
  const when = isOpen
    ? displayString('page.contests.contestsEntriesClose')
    : contest.status === ContestStatus.DRAFT ? displayString('page.contests.contestsStarts') : displayString('page.contests.contestsStarted');
  return <OnAndWhen date={date} on={eventOf(row)} when={when} />;
}

/** How many entries a finished contest ranked. A current contest's entries are counted on its own page, which lists them (#3980). */
function RankedEntriesCell({ contest }: { contest: FinishedContestDto }) {
  const { locale } = useDisplayPreferences();
  return <span className="tabular-nums">{formatNumber(contest.rankedEntryCount, locale)}</span>;
}

/**
 * Commissioner tools › Contests: the league's contests in one table with search, an Active /
 * History switch and paging. A row opens the contest; its "⋯" holds the quick actions. History shows one
 * year's finished contests at a time (#1161), the year in the link (`?year=2025`), else the newest,
 * as the Championship page lists them; one whose contest is gone opens nothing.
 */
export function ManageContestsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const contestsQuery = useLeagueContestsQuery(leagueId);
  const yearsQuery = useContestFinishedYearsQuery(leagueId);
  const filter = useListView(CONTEST_VIEWS);
  const years = useMemo(() => yearsQuery.data ?? [], [yearsQuery.data]);
  const [chosenYear] = useAddressChoice(HISTORY_YEAR_PARAM, years.map(String));
  const year = chosenYear === null ? null : Number(chosenYear);
  const historyQuery = useLeagueFinishedContestsQuery(leagueId, filter === 'history' ? year : null);

  const activeContests = useMemo(() => contestsQuery.data ?? [], [contestsQuery.data]);
  const historyContests = useMemo(() => historyQuery.data ?? [], [historyQuery.data]);

  // The rows keep the API's order (#3140): current contests Open, Live, then Set up, each by start;
  // finished ones newest first. A row's sport (its sports league, once finished) searches the table.
  const rows = useMemo<ContestRow[]>(
    () => filter === 'active'
      ? activeContests.map((contest) => ({ view: 'active', contest }))
      : historyContests.map((contest) => ({ view: 'history', contest })),
    [activeContests, filter, historyContests],
  );

  const columns = useMemo<ColumnDef<ContestRow, string>[]>(
    () => [
      {
        id: 'contest',
        header: displayString('page.contests.contestsContest'),
        accessorFn: (row) => row.contest.name,
        enableSorting: false,
        cell: ({ row }) => (
          <div>
            <div className="font-semibold">{row.original.contest.name}</div>
            <div className="text-xs text-muted-foreground">{formatContestTypeName(row.original.contest.contestType)}</div>
            {/* A phone has no room for the Event column: the event goes under the name (#2699). */}
            <div className="mt-1 sm:hidden" data-testid={`manage-contests-row-${row.original.contest.id}-event-phone`}>
              <OnCell row={row.original} />
            </div>
          </div>
        ),
      },
      {
        id: 'status',
        header: displayString('page.contests.contestsStatus'),
        enableSorting: false,
        enableGlobalFilter: false,
        cell: ({ row }) => <EnumBadge enum="ContestStatus" value={row.original.view === 'history' ? ContestStatus.COMPLETED : row.original.contest.status} />,
      },
      {
        id: 'event',
        header: displayString('page.contests.contestsEvent'),
        accessorFn: eventOf,
        enableSorting: false,
        meta: { screen: 'wide' },
        cell: ({ row }) => <OnCell row={row.original} />,
      },
      // Only History counts entries: the ones each finished contest ranked.
      ...(filter === 'history' ? [{
        id: 'entries',
        header: displayString('page.contests.contestsEntries'),
        enableSorting: false,
        enableGlobalFilter: false,
        cell: ({ row }) => (row.original.view === 'history' ? <RankedEntriesCell contest={row.original.contest} /> : null),
      } satisfies ColumnDef<ContestRow, string>] : []),
    ],
    [filter],
  );

  if (!league) {
    return null;
  }

  const hasContests = activeContests.length > 0 || years.length > 0;
  const isLoading = contestsQuery.isLoading || yearsQuery.isLoading;
  const isError = contestsQuery.isError || yearsQuery.isError;

  return (
    <section className="space-y-6" data-testid="manage-contests-page">
      <PageHeader
        actions={
          league.status === LeagueStatus.ACTIVE ? (
            <>
              <LinkButton
                data-testid="manage-contests-contest-types-link"
                size="sm"
                to={buildLeagueContestTypesPath(league.leagueCode)}
                variant="secondary"
              >
                {displayString('page.contests.contestsContestTypes')}
              </LinkButton>
              <CreateButton
                data-testid="manage-contests-create-link"
                label={displayString('page.contests.contestsCreateContest')}
                size="sm"
                to={buildLeagueAdminContestCreatePath(league.leagueCode)}
              />
            </>
          ) : (
            <Chip tone="inactive">{displayString('page.contests.contestsLeagueInactive')}</Chip>
          )
        }
        title={displayString('page.contests.contestsTitle')}
      />

      {isLoading ? (
        <LoadingState rows={3} body={displayString('page.contests.contestsLoading')} />
      ) : isError ? (
        <ErrorState body={displayString('page.contests.contestsLoadFailed')} onRetry={refetchFailed(contestsQuery, yearsQuery)} />
      ) : !hasContests ? (
        <EmptyState
          body={displayString('page.contests.contestsCreateFirst')}
          testId="manage-contests-empty"
          title={displayString('page.contests.contestsNoneYet')}
        />
      ) : (
        <DataGrid
          columns={columns}
          data={rows}
          emptyMessage={displayString('page.contests.contestsNoMatch')}
          rowNoun="page.shared.gridRowContest"
          getRowId={(row) => row.contest.id}
          getRowLink={(row) => {
            const contestId = contestIdOf(row);
            return contestId === null ? null : buildLeagueAdminContestPath(leagueCode, contestId);
          }}
          rowActions={(row) => row.view === 'history' ? (
            <FinishedContestRowActions leagueCode={leagueCode} result={row.contest} />
          ) : (
            <ManageContestsRowActions
              contest={row.contest}
              leagueCode={leagueCode}
              leagueId={leagueId}
            />
          )}
          rowTestId={(row) => `manage-contests-row-${row.contest.id}`}
          search={{ label: displayString('page.contests.contestsFind'), testId: 'manage-contests-search' }}
          showColumnFilters={false}
          tableTestId="manage-contests-table"
          views={CONTEST_VIEWS}
          // History's season sits beside History, the view it narrows.
          viewFilter={filter === 'history' && year !== null
            ? yearPickerProps({ param: HISTORY_YEAR_PARAM, testId: 'manage-contests-history-year', years })
            : undefined}
          // The finished contests load a year at a time, in the card under the views.
          viewStatus={filter !== 'history' ? undefined : historyQuery.isError ? (
            <ErrorState body={displayString('page.contests.contestsHistoryLoadFailed', { year: year ?? '' })} onRetry={() => void historyQuery.refetch()} size="inline" testId="manage-contests-history-error" />
          ) : historyQuery.isLoading ? (
            <LoadingState rows={3} body={displayString('page.contests.contestsLoadingFinished')} size="inline" />
          ) : undefined}
        />
      )}
    </section>
  );
}

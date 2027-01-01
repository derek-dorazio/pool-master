import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { assertNever, ContestStatus, formatContestTypeName, type ContestType } from '@poolmaster/contract';
import { useParams } from 'react-router';
import type { ContestSummaryDto, FinishedContestDto } from '@/lib/api';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  ListPage,
  actionOf,
  refusalOf,
  useAddressChoice,
  useListView,
  yearPickerProps,
  type DataGridColumns,
  type DetailFact,
} from '@/features/shared/ui';
import { currentContestRowActions, finishedContestRowActions } from './manage-contests-row-actions';
import {
  contestFinishedYearsQueryOptions,
  currentContestRowsQueryOptions,
  leagueFinishedContestsQueryOptions,
  useContestFinishedYearsQuery,
} from './use-league-contests-query';

/** The current contests, or the finished ones, a season at a time: two different reads. */
const CONTEST_VIEWS = {
  label: displayString('page.contests.contestsToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.contests.contestsActive'), testId: 'manage-contests-filter-active', value: 'active', empty: displayString('page.contests.contestsNoneActive') },
    { label: displayString('page.contests.contestsHistory'), testId: 'manage-contests-filter-history', value: 'history', empty: displayString('page.contests.contestsNoneFinished') },
  ],
} as const;

/** History's season, kept in the link so it survives a reload or a shared link. */
const HISTORY_YEAR_PARAM = 'year';

/** What a contest is and its type, for either view. The rows keep the API's order (#3140), so no column sorts. */
function contestColumn<TRow extends { name: string; contestType: ContestType }>(): DataGridColumns<TRow>[number] {
  return {
    id: 'contest',
    header: displayString('page.contests.contestsContest'),
    accessorFn: (contest) => contest.name,
    enableSorting: false,
    enableColumnFilter: false,
    meta: { type: { kind: 'name', detail: ({ contestType }) => ({ kind: 'text', text: formatContestTypeName(contestType) }) } },
  };
}

/** Where a contest stands, as the enum's badge. */
function statusColumn<TRow>(statusOf: (contest: TRow) => ContestStatus): DataGridColumns<TRow>[number] {
  return {
    id: 'status',
    header: displayString('page.contests.contestsStatus'),
    accessorFn: statusOf,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableSorting: false,
    meta: { type: { kind: 'status', enumName: 'ContestStatus' } },
  };
}

/** What a contest is on, which the search also finds it by, over the one date its row shows. */
function eventColumn<TRow>(eventOf: (contest: TRow) => string, dateOf: (contest: TRow) => DetailFact | null): DataGridColumns<TRow>[number] {
  return {
    id: 'event',
    header: displayString('page.contests.contestsEvent'),
    accessorFn: eventOf,
    enableColumnFilter: false,
    enableSorting: false,
    meta: { screen: 'foldsUnderName', type: { kind: 'text', detail: dateOf } },
  };
}

/** A date with its words, or none while the API has no such date. */
function labelledDate(label: string, value: string | null): DetailFact | null {
  return value === null ? null : { kind: 'labelledDate', label, value };
}

/** The date a current contest's row shows, each status's own: when entries close while it is open, else when it starts or started. */
function currentDateOf(contest: ContestSummaryDto): DetailFact | null {
  switch (contest.status) {
    case ContestStatus.DRAFT:
      return labelledDate(displayString('page.contests.contestsStarts'), contest.startsAt);
    case ContestStatus.OPEN:
      return labelledDate(displayString('page.contests.contestsEntriesClose'), contest.locksAt);
    case ContestStatus.ACTIVE:
    case ContestStatus.COMPLETED:
      return labelledDate(displayString('page.contests.contestsStarted'), contest.startsAt);
    default:
      return assertNever(contest.status);
  }
}

/** Active: each contest by the one event or Season the API names it on. Its entries are counted on its own page (#3980). */
const CURRENT_COLUMNS: DataGridColumns<ContestSummaryDto> = [
  contestColumn(),
  statusColumn((contest) => contest.status),
  eventColumn(
    ({ eventName }) => (eventName === null ? displayString('page.contests.contestsNoEvent') : eventNameLabel(eventName)),
    currentDateOf,
  ),
];

/** History: each finished contest by its sports league, with how many entries it ranked. */
const FINISHED_COLUMNS: DataGridColumns<FinishedContestDto> = [
  contestColumn(),
  // Every contest this read answers has gone final; the row carries no status of its own.
  statusColumn(() => ContestStatus.COMPLETED),
  eventColumn(
    ({ sportLeagueName }) => sportLeagueName,
    ({ completedAt }) => labelledDate(displayString('page.contests.contestsFinished'), completedAt),
  ),
  {
    id: 'entries',
    header: displayString('page.contests.contestsEntries'),
    accessorFn: ({ rankedEntryCount }) => rankedEntryCount,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableSorting: false,
    meta: { type: { kind: 'number' } },
  },
];

/**
 * Commissioner tools › Contests: the league's contests in one list with search and an Active /
 * History switch. A row opens the contest; its "⋯" holds the quick actions. History shows one
 * year's finished contests at a time (#1161), the year in the link (`?year=2025`), else the newest,
 * as the Championship page lists them; one whose contest is gone opens nothing.
 */
export function ManageContestsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const isHistory = useListView(CONTEST_VIEWS) === 'history';
  const { data: finishedYears } = useContestFinishedYearsQuery(leagueId);
  const years = finishedYears ?? [];
  const [chosenYear] = useAddressChoice(HISTORY_YEAR_PARAM, years.map(String));
  const refusal = refusalOf('LeagueChangeRefusal', changeRefusal);

  // What the list is, whichever view is chosen.
  const list = {
    create: { label: displayString('page.contests.contestsCreateContest'), refusal, to: pathTo('createContest', { leagueCode }) },
    firstUse: { title: displayString('page.contests.contestsNoneYet'), body: displayString('page.contests.contestsCreateFirst') },
    header: {
      title: displayString('page.contests.contestsTitle'),
      actions: [actionOf.goes({
        label: displayString('page.contests.contestsContestTypes'),
        testId: 'manage-contests-contest-types-link',
        to: pathTo('contestTypes', { leagueCode }),
      })],
    },
    rowNoun: 'page.shared.gridRowContest',
    search: displayString('page.contests.contestsFind'),
    testId: 'manage-contests',
    views: CONTEST_VIEWS,
  } as const;

  if (isHistory) {
    return (
      <ListPage<FinishedContestDto>
        {...list}
        {...historyRead(leagueId, chosenYear)}
        columns={FINISHED_COLUMNS}
        row={{ to: ({ contestId }) => (contestId === null ? null : pathTo('manageContest', { leagueCode, contestId })) }}
        rowName={({ name }) => name}
        rowActions={(contest) => finishedContestRowActions(contest, leagueCode)}
        // History's season sits beside History, the view it narrows.
        viewFilter={years.length > 0
          ? yearPickerProps({ param: HISTORY_YEAR_PARAM, testId: 'manage-contests-history-year', years: years.map((year) => ({ year })) })
          : undefined}
      />
    );
  }
  return (
    <ListPage<ContestSummaryDto>
      {...list}
      columns={CURRENT_COLUMNS}
      failed={displayString('page.contests.contestsLoadFailed')}
      loading={displayString('page.contests.contestsLoading')}
      read={currentContestRowsQueryOptions(leagueId)}
      row={{ to: ({ id }) => pathTo('manageContest', { leagueCode, contestId: id }) }}
      rowName={({ name }) => name}
      rowActions={(contest) => currentContestRowActions(contest, { leagueCode, leagueId, refusal })}
    />
  );
}

/**
 * History's read: the chosen year's finished contests. Until a year is known the list waits on the
 * league's finished years, and a league with none has nothing to list.
 */
function historyRead(leagueId: string, year: string | null) {
  const loading = displayString('page.contests.contestsLoadingFinished');
  if (year === null) {
    return { loading, read: { ...contestFinishedYearsQueryOptions(leagueId), select: (): FinishedContestDto[] => [] } };
  }
  return {
    loading,
    failed: displayString('page.contests.contestsHistoryLoadFailed', { year }),
    read: leagueFinishedContestsQueryOptions(leagueId, Number(year)),
  };
}

import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { ContestStatus, formatContestTypeName, LeagueStatus } from '@poolmaster/contract';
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
  LinkButton,
  ListPage,
  Text,
  formatNumber,
  useAddressChoice,
  useDisplayPreferences,
  useListView,
  yearPickerProps,
  type DataGridColumns,
  type DetailFact,
} from '@/features/shared/ui';
import { contestRowActions, finishedContestRowActions } from './manage-contests-row-actions';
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

/** A contest in setup, open or live, or one that has finished, as its championship year lists it. */
type ContestRow = ContestSummaryDto | FinishedContestDto;

function isFinished(contest: ContestRow): contest is FinishedContestDto {
  return 'completedAt' in contest;
}

/** The contest a row opens: none once a closed year's contest is gone. */
function contestIdOf(contest: ContestRow): string | null {
  return isFinished(contest) ? contest.contestId : contest.id;
}

/**
 * What the Event column shows and searches by: what a current contest is played on, as the API
 * names it (`eventName`: its event, or its Season when it covers several), and a finished one's
 * sports league.
 */
function eventOf(contest: ContestRow): string {
  if (isFinished(contest)) return contest.sportLeagueName;
  return contest.eventName === null ? displayString('page.contests.contestsNoEvent') : eventNameLabel(contest.eventName);
}

/**
 * The date under what a contest is on: when a current one's entries close (Open) or when it starts
 * (Set up, Live), as its row answers them; when a finished one went final. The words follow the
 * status the API sent. None while the contest has no such date. Each of a current contest's events
 * is on its own page (#3980).
 */
function dateOf(contest: ContestRow): DetailFact | null {
  if (isFinished(contest)) {
    return { kind: 'labelledDate', label: displayString('page.contests.contestsFinished'), value: contest.completedAt };
  }
  const isOpen = contest.status === ContestStatus.OPEN;
  const value = isOpen ? contest.locksAt : contest.startsAt;
  if (value === null) return null;
  const label = isOpen
    ? displayString('page.contests.contestsEntriesClose')
    : contest.status === ContestStatus.DRAFT ? displayString('page.contests.contestsStarts') : displayString('page.contests.contestsStarted');
  return { kind: 'labelledDate', label, value };
}

/** How many entries a finished contest ranked. A current contest's entries are counted on its own page, which lists them (#3980). */
function RankedEntriesCell({ contest }: { contest: FinishedContestDto }) {
  const { locale } = useDisplayPreferences();
  return <Text numeric size="inherit">{formatNumber(contest.rankedEntryCount, locale)}</Text>;
}

/** The rows keep the API's order (#3140), so no column sorts; the search reads the name and the event. */
const COLUMNS: DataGridColumns<ContestRow> = [
  {
    id: 'contest',
    header: displayString('page.contests.contestsContest'),
    accessorFn: (contest) => contest.name,
    enableSorting: false,
    enableColumnFilter: false,
    meta: { type: { kind: 'name', detail: ({ contestType }) => ({ kind: 'text', text: formatContestTypeName(contestType) }) } },
  },
  {
    id: 'status',
    header: displayString('page.contests.contestsStatus'),
    accessorFn: (contest) => (isFinished(contest) ? ContestStatus.COMPLETED : contest.status),
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableSorting: false,
    meta: { type: { kind: 'status', enumName: 'ContestStatus' } },
  },
  {
    id: 'event',
    header: displayString('page.contests.contestsEvent'),
    accessorFn: eventOf,
    enableColumnFilter: false,
    enableSorting: false,
    meta: { screen: 'foldsUnderName', type: { kind: 'text', detail: dateOf } },
  },
];

/** Only History counts entries: the ones each finished contest ranked. */
const HISTORY_COLUMNS: DataGridColumns<ContestRow> = [
  ...COLUMNS,
  {
    id: 'entries',
    header: displayString('page.contests.contestsEntries'),
    enableGlobalFilter: false,
    enableSorting: false,
    cell: ({ row }) => (isFinished(row.original) ? <RankedEntriesCell contest={row.original} /> : null),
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
  const { league } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const isHistory = useListView(CONTEST_VIEWS) === 'history';
  const { data: finishedYears } = useContestFinishedYearsQuery(leagueId);
  const years = useMemo(() => finishedYears ?? [], [finishedYears]);
  const [chosenYear] = useAddressChoice(HISTORY_YEAR_PARAM, years.map(String));

  if (!league) {
    return null;
  }

  return (
    <ListPage<ContestRow>
      {...(isHistory ? historyList(leagueId, chosenYear) : { loading: displayString('page.contests.contestsLoading'), failed: displayString('page.contests.contestsLoadFailed'), read: currentContestRowsQueryOptions(leagueId) })}
      columns={isHistory ? HISTORY_COLUMNS : COLUMNS}
      create={league.status === LeagueStatus.ACTIVE
        ? { label: displayString('page.contests.contestsCreateContest'), to: buildLeagueAdminContestCreatePath(leagueCode) }
        : undefined}
      firstUse={{ title: displayString('page.contests.contestsNoneYet'), body: displayString('page.contests.contestsCreateFirst') }}
      header={{
        title: displayString('page.contests.contestsTitle'),
        ...(league.status === LeagueStatus.ACTIVE
          ? {
              actions: (
                <LinkButton data-testid="manage-contests-contest-types-link" size="sm" to={buildLeagueContestTypesPath(leagueCode)} variant="secondary">
                  {displayString('page.contests.contestsContestTypes')}
                </LinkButton>
              ),
            }
          : { status: <Chip tone="inactive">{displayString('page.contests.contestsLeagueInactive')}</Chip> }),
      }}
      row={{
        to: (contest) => {
          const contestId = contestIdOf(contest);
          return contestId === null ? null : buildLeagueAdminContestPath(leagueCode, contestId);
        },
      }}
      rowActions={(contest) => (isFinished(contest) ? finishedContestRowActions(contest, leagueCode) : contestRowActions(contest, { leagueCode, leagueId }))}
      rowName={(contest) => contest.name}
      rowNoun="page.shared.gridRowContest"
      search={displayString('page.contests.contestsFind')}
      testId="manage-contests"
      // History's season sits beside History, the view it narrows.
      viewFilter={isHistory && years.length > 0
        ? yearPickerProps({ param: HISTORY_YEAR_PARAM, testId: 'manage-contests-history-year', years })
        : undefined}
      views={CONTEST_VIEWS}
    />
  );
}

/**
 * History's read: the chosen year's finished contests. Until a year is known the list waits on the
 * league's finished years, and a league with none has nothing to list.
 */
function historyList(leagueId: string, year: string | null) {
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

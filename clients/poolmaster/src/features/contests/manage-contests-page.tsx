import { eventNameLabel, displayString } from '@poolmaster/shared/display-strings';
import { ContestStatus, formatContestTypeName  } from '@poolmaster/shared/domain';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import type { ContestDto } from '@/lib/api';
import {
  buildLeagueAdminContestCreatePath,
  buildLeagueAdminContestPath,
  buildLeagueContestTypesPath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Chip,
  DataGrid,
  DateDisplay,
  EmptyState,
  ErrorState,
  LinkButton,
  LoadingState,
  PageHeader,
  refetchFailed,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { eventOfFirstSlot, type ContestEvent } from './contest-events';
import { ContestHistoryYearPicker } from './contest-history-year-picker';
import { ContestStatusBadge } from './contest-status-badge';
import { ManageContestsRowActions } from './manage-contests-row-actions';
import { chooseContestHistoryYear } from './contest-history';
import {
  useContestFinishedYearsQuery,
  useLeagueContestsQuery,
  useLeagueFinishedContestsQuery,
} from './use-league-contests-query';

type ContestFilter = 'active' | 'history';

type ContestRow = {
  contest: ContestDto;
  event: ContestEvent | null;
  eventName: string;
  formatName: string;
};

/** Not yet open first, then by event start (soonest first); a contest whose event is unknown last. */
function compareContestRows(left: ContestRow, right: ContestRow) {
  const leftNotOpen = left.contest.status === ContestStatus.DRAFT ? 0 : 1;
  const rightNotOpen = right.contest.status === ContestStatus.DRAFT ? 0 : 1;
  if (leftNotOpen !== rightNotOpen) {
    return leftNotOpen - rightNotOpen;
  }
  const leftStart = left.event ? Date.parse(left.event.startDate) : Number.POSITIVE_INFINITY;
  const rightStart = right.event ? Date.parse(right.event.startDate) : Number.POSITIVE_INFINITY;
  return leftStart - rightStart;
}

/** The finished contests read newest first: the latest event is the one a commissioner looks for. */
function compareHistoryRows(left: ContestRow, right: ContestRow) {
  return compareContestRows(right, left);
}

function EventCell({ contest, event }: { contest: ContestDto; event: ContestEvent | null }) {
  if (!event) {
    return <span className="text-muted-foreground">{displayString('page.contests.contestsNoEvent')}</span>;
  }
  const when = contest.status === ContestStatus.OPEN
    ? displayString('page.contests.contestsEntriesClose')
    : contest.status === ContestStatus.DRAFT ? displayString('page.contests.contestsStarts') : displayString('page.contests.contestsStarted');

  return (
    <div>
      <div>
        {eventNameLabel(event)}
        {contest.sportEvents.length > 1 ? <span className="text-muted-foreground">{displayString('page.contests.contestsAndMore', { n: contest.sportEvents.length - 1 })}</span> : null}
      </div>
      <div className="text-xs text-muted-foreground">
        {when} <DateDisplay tone="inherit" value={event.startDate} />
      </div>
    </div>
  );
}

function EntriesCell({ contest, teamCount }: { contest: ContestDto; teamCount: number }) {
  const { locale } = useDisplayPreferences();
  if (contest.status === ContestStatus.DRAFT) {
    return <span className="text-muted-foreground">{displayString('page.contests.contestsNotOpen')}</span>;
  }
  const entryCount = contest.entryCount ?? 0;
  return (
    <span className="tabular-nums">
      {formatNumber(entryCount, locale)}
      {contest.status === ContestStatus.OPEN ? <span className="text-muted-foreground">{displayString('page.contests.contestsOfMembers', { total: formatNumber(teamCount, locale) })}</span> : null}
    </span>
  );
}

/**
 * Commissioner tools › Contests: the league's contests in one table with search, an Active /
 * History switch and paging. A row opens the contest; its "⋯" holds the quick actions. History shows one
 * year's finished contests at a time (#1161), the year in the link (`?year=2025`), else the newest.
 */
export function ManageContestsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { query: leagueQuery, league } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const contestsQuery = useLeagueContestsQuery(leagueId);
  const yearsQuery = useContestFinishedYearsQuery(leagueId);
  const [filter, setFilter] = useState<ContestFilter>('active');
  const [searchParams] = useSearchParams();
  const years = useMemo(() => yearsQuery.data ?? [], [yearsQuery.data]);
  const year = chooseContestHistoryYear(years, searchParams.get('year'));
  const historyQuery = useLeagueFinishedContestsQuery(leagueId, filter === 'history' ? year : null);

  const activeContests = useMemo(() => contestsQuery.data ?? [], [contestsQuery.data]);
  const historyContests = useMemo(() => historyQuery.data ?? [], [historyQuery.data]);
  const shownContests = filter === 'active' ? activeContests : historyContests;

  // The first event's name and start sort and search the table; the contest list carries them (#577).
  const rows = useMemo<ContestRow[]>(() => {
    const built = shownContests.map((contest) => {
      const event = eventOfFirstSlot(contest);
      return {
        contest,
        event,
        eventName: event === null ? '' : eventNameLabel(event),
        formatName: formatContestTypeName(contest.contestType),
      };
    });
    return built.sort(filter === 'active' ? compareContestRows : compareHistoryRows);
  }, [filter, shownContests]);

  const teamCount = leagueQuery.data?.activeTeamCount ?? 0;
  const isLeagueActive = league?.isActive ?? false;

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
            <div className="text-xs text-muted-foreground">{row.original.formatName}</div>
            {/* A phone has no room for the Event column: the event goes under the name (#2699). */}
            <div className="mt-1 sm:hidden" data-testid={`manage-contests-row-${row.original.contest.id}-event-phone`}>
              <EventCell contest={row.original.contest} event={row.original.event} />
            </div>
          </div>
        ),
      },
      {
        id: 'status',
        header: displayString('page.contests.contestsStatus'),
        enableSorting: false,
        enableGlobalFilter: false,
        cell: ({ row }) => <ContestStatusBadge status={row.original.contest.status} />,
      },
      {
        id: 'event',
        header: displayString('page.contests.contestsEvent'),
        accessorFn: (row) => row.eventName,
        enableSorting: false,
        meta: { screen: 'wide' },
        cell: ({ row }) => <EventCell contest={row.original.contest} event={row.original.event} />,
      },
      {
        id: 'entries',
        header: displayString('page.contests.contestsEntries'),
        enableSorting: false,
        enableGlobalFilter: false,
        cell: ({ row }) => <EntriesCell contest={row.original.contest} teamCount={teamCount} />,
      },
    ],
    [teamCount],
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
          league.isActive ? (
            <>
              <LinkButton
                data-testid="manage-contests-contest-types-link"
                size="sm"
                to={buildLeagueContestTypesPath(league.leagueCode)}
                variant="secondary"
              >
                {displayString('page.contests.contestsContestTypes')}
              </LinkButton>
              <LinkButton
                data-testid="manage-contests-create-link"
                size="sm"
                to={buildLeagueAdminContestCreatePath(league.leagueCode)}
              >
                {displayString('page.contests.contestsCreateContest')}
              </LinkButton>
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
          action={
            league.isActive ? (
              <LinkButton to={buildLeagueAdminContestCreatePath(league.leagueCode)} variant="secondary">
                {displayString('page.contests.contestsCreateContest')}
              </LinkButton>
            ) : null
          }
          body={displayString('page.contests.contestsCreateFirst')}
          testId="manage-contests-empty"
          title={displayString('page.contests.contestsNoneYet')}
        />
      ) : (
        <DataGrid
          columns={columns}
          data={rows}
          emptyMessage={shownContests.length
            ? displayString('page.contests.contestsNoMatch')
            : filter === 'active' ? displayString('page.contests.contestsNoneActive') : displayString('page.contests.contestsNoneFinished')}
          getRowId={(row) => row.contest.id}
          getRowLink={(row) => buildLeagueAdminContestPath(leagueCode, row.contest.id)}
          rowActions={(row) => (
            <ManageContestsRowActions
              contest={row.contest}
              isLeagueActive={isLeagueActive}
              leagueCode={leagueCode}
              leagueId={leagueId}
            />
          )}
          rowTestId={(row) => `manage-contests-row-${row.contest.id}`}
          search={{ label: displayString('page.contests.contestsFind'), testId: 'manage-contests-search' }}
          showColumnFilters={false}
          tableTestId="manage-contests-table"
          views={{
            label: displayString('page.contests.contestsToShow'),
            onChange: (value) => setFilter(value === 'history' ? 'history' : 'active'),
            options: [
              // poolmaster-allow-list-lookup: counts the league's current contests, listed right below it
              { count: activeContests.length, label: displayString('page.contests.contestsActive'), testId: 'manage-contests-filter-active', value: 'active' },
              { label: displayString('page.contests.contestsHistory'), testId: 'manage-contests-filter-history', value: 'history' },
            ],
            // The finished contests load a year at a time, in the card under the views.
            status: filter !== 'history' ? undefined : historyQuery.isError ? (
              <ErrorState body={displayString('page.contests.contestsHistoryLoadFailed', { year: year ?? '' })} onRetry={() => void historyQuery.refetch()} size="inline" testId="manage-contests-history-error" />
            ) : historyQuery.isLoading ? (
              <LoadingState rows={3} body={displayString('page.contests.contestsLoadingFinished')} size="inline" />
            ) : undefined,
            // History's season sits beside History, the view it narrows.
            end: filter === 'history' && year !== null ? (
              <ContestHistoryYearPicker testId="manage-contests-history-year" year={year} years={years} />
            ) : undefined,
            value: filter,
          }}
        />
      )}
    </section>
  );
}

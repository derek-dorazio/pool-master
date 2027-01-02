import { SportEventReleaseModeOrder, SportEventStatusOrder, SportLeagueIssueTypeOrder, type SportEventReleaseMode, type SportLeagueIssueType } from '@poolmaster/contract';
import { displayString, enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import { ListSection, QueryState, type DataGridColumns } from '@/features/shared/ui';
import { listSportLeagueEventOverviewsOptions, type ListSportLeagueEventOverviewsResponse, type SportLeagueDto, type SportLeagueEventOverviewDto, type SportLeagueSeasonDto } from '@/lib/api';
import { useLeaguePage } from './league-page-context';
import { LeagueSyncsCard } from './league-syncs-card';
import { buildSportEventPath } from './manage-navigation';

/** The Events list's columns: Season lists the league's Seasons by name and opens on the current one. */
function columnsFor(seasons: readonly SportLeagueSeasonDto[], currentSeasonId: string | null): DataGridColumns<SportLeagueEventOverviewDto> {
  return [
    {
      id: 'name',
      accessorFn: (event) => eventNameLabel(event),
      header: displayString('page.rootAdmin.leagueEventsName'),
      meta: { info: displayString('page.rootAdmin.leagueEventsNameInfo'), pinned: 'start', type: { kind: 'name' } },
    },
    {
      id: 'issues',
      accessorFn: ({ issues }) => issues.map(({ type }) => type),
      header: displayString('page.rootAdmin.leagueEventsIssues'),
      enableSorting: false,
      meta: {
        info: displayString('page.rootAdmin.leagueEventsIssuesInfo'),
        type: { kind: 'enum', manyPerCell: true, order: SportLeagueIssueTypeOrder, label: (type) => enumLabel('SportLeagueIssueType', type as SportLeagueIssueType) },
      },
    },
    {
      accessorKey: 'status',
      header: displayString('page.rootAdmin.leagueEventsStatus'),
      meta: { info: displayString('page.rootAdmin.leagueEventsStatusInfo'), type: { kind: 'status', enumName: 'SportEventStatus', order: SportEventStatusOrder } },
    },
    {
      accessorKey: 'startDate',
      header: displayString('page.rootAdmin.leagueEventsStarts'),
      meta: { info: displayString('page.rootAdmin.leagueEventsStartsInfo'), type: { kind: 'datetime', direction: 'both' } },
    },
    {
      id: 'season',
      accessorKey: 'sportLeagueSeasonId',
      header: displayString('page.rootAdmin.leagueEventsSeason'),
      meta: {
        info: displayString('page.rootAdmin.leagueEventsSeasonInfo'),
        type: {
          kind: 'enum',
          values: seasons.map(({ id, name }) => ({ value: id, label: name })),
          initial: currentSeasonId === null ? undefined : [currentSeasonId],
        },
      },
    },
    {
      accessorKey: 'releaseMode',
      header: displayString('page.rootAdmin.leagueEventsRelease'),
      meta: {
        info: displayString('page.rootAdmin.leagueEventsReleaseInfo'),
        type: { kind: 'enum', order: SportEventReleaseModeOrder, label: (mode) => enumLabel('SportEventReleaseMode', mode as SportEventReleaseMode, { form: 'short' }) },
      },
    },
    {
      accessorKey: 'releaseAt',
      header: displayString('page.rootAdmin.leagueEventsReleaseDate'),
      meta: { info: displayString('page.rootAdmin.leagueEventsReleaseDateInfo'), type: { kind: 'datetime', direction: 'both' } },
    },
    {
      accessorKey: 'fieldSize',
      header: displayString('page.rootAdmin.leagueEventsField'),
      meta: { info: displayString('page.rootAdmin.leagueEventsFieldInfo'), type: { kind: 'number' } },
    },
    {
      accessorKey: 'lastSyncedAt',
      header: displayString('page.rootAdmin.leagueEventsLastSynced'),
      meta: { info: displayString('page.rootAdmin.leagueEventsLastSyncedInfo'), type: { kind: 'datetime', direction: 'past' } },
    },
  ];
}

/**
 * The League page's Events view (#1866): the syncs that feed the league's events, then every event
 * of every Season, opening on the current one. A row opens its event page.
 */
export function LeagueEventsTab() {
  const { sportLeague } = useLeaguePage();
  const seasonsQuery = useSportLeagueSeasonsQuery(sportLeague.id);
  return (
    <>
      <LeagueSyncsCard sportLeagueId={sportLeague.id} />
      <QueryState
        error={displayString('page.rootAdmin.leagueEventsFailed')}
        loading={displayString('page.rootAdmin.leagueEventsLoading')}
        query={seasonsQuery}
        size="tile"
        testId="root-admin-league-events-seasons"
      >
        {(seasons) => <EventsSection seasons={seasons} sportLeague={sportLeague} />}
      </QueryState>
    </>
  );
}

function EventsSection({ seasons, sportLeague }: { seasons: readonly SportLeagueSeasonDto[]; sportLeague: SportLeagueDto }) {
  return (
    <ListSection
      columns={columnsFor(seasons, sportLeague.currentSeasonId)}
      empty={displayString('page.rootAdmin.leagueEventsNone')}
      failed={displayString('page.rootAdmin.leagueEventsFailed')}
      loading={displayString('page.rootAdmin.leagueEventsLoading')}
      read={{
        ...listSportLeagueEventOverviewsOptions({ path: { sportLeagueId: sportLeague.id } }),
        select: ({ events }: ListSportLeagueEventOverviewsResponse) => events,
      }}
      row={{ to: ({ id }) => buildSportEventPath(sportLeague.sportUrlSegment, id) }}
      rowNoun="page.shared.gridRowEvent"
      testId="root-admin-league-events"
      title={displayString('page.rootAdmin.leagueEventsTitle')}
      urlKey="events"
    />
  );
}

import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { StartPrecision, StartWatchStateOrder, type StartWatchState } from '@poolmaster/shared/domain';
import { StatusBadge, Text, type DataGridOption } from '@/features/shared/ui';
import { START_WATCH_BADGE_TONES, startsInText, upcomingStartAt, upcomingStartName, type UpcomingStartRow } from './upcoming-starts-rows';

const columnHelper = createColumnHelper<UpcomingStartRow>();

/** The sport leagues on the watch, by name: the Sport league column's filter options. */
export function upcomingStartLeagueOptions(rows: readonly UpcomingStartRow[]): DataGridOption[] {
  const names = new Map(rows.map((row) => [row.slot.sportLeague.id, row.slot.sportLeague.name]));
  return [...names].map(([value, label]) => ({ value, label })).sort((left, right) => left.label.localeCompare(right.label));
}

/** The line's status: the feed's for a Game, the slot's own (from its Matches) for a slot. */
function statusText(row: UpcomingStartRow): string {
  return row.game === null ? enumLabel('SeasonSlotStatus', row.slot.status) : enumLabel('MatchStatus', row.game.status);
}

/** Upcoming starts' columns (#3067), each explained behind its (i), for the leagues on the watch. */
export const upcomingStartColumns = (leagues: readonly DataGridOption[]) => [
  columnHelper.accessor('watchState', {
    header: 'Watch',
    meta: {
      info: 'Where it stands against its posted start, as the API judges it. No start time: none posted yet, or a day with no time. Not live after start: its start passed a while ago and the feed still calls it scheduled; Sync scores asks the feed again. Within the hour: starting soon, or only just passed.',
      type: { kind: 'enum', order: StartWatchStateOrder, label: (state) => enumLabel('StartWatchState', state as StartWatchState) },
    },
    cell: ({ getValue }) => <StatusBadge tone={START_WATCH_BADGE_TONES[getValue()]}>{enumLabel('StartWatchState', getValue())}</StatusBadge>,
  }),
  columnHelper.accessor((row) => row.slot.sportLeague.id, {
    id: 'sportLeague',
    header: 'Sport league',
    meta: { info: 'The sport league whose feed posts the start.', type: { kind: 'enum', values: leagues } },
    cell: ({ row }) => row.original.slot.sportLeague.name,
  }),
  columnHelper.accessor((row) => upcomingStartName(row), {
    id: 'name',
    header: 'Event · Slot · Game',
    meta: { info: 'A Season slot, with the event playing it, and under it each of its Games starting in the window or holding a start finding, by its sides.', type: { kind: 'text' } },
    cell: ({ getValue, row }) => (row.original.game === null
      ? <Text variant="strong">{getValue()}</Text>
      : <span className="pl-6">{getValue()}</span>),
  }),
  columnHelper.accessor((row) => upcomingStartAt(row), {
    id: 'startsAt',
    header: 'Posted start',
    meta: {
      info: 'The start the feed posted, in your time zone: a slot\'s is its first Game\'s kickoff. Date only: the feed sent the day with no time. Entered: a root admin entered it, held until the feed sends a timed one.',
      type: { kind: 'datetime', direction: 'both' },
    },
  }),
  columnHelper.accessor('minutesToStart', {
    header: 'Starts',
    meta: { info: 'How long until its posted start, or since it, when the page last read the watch.', type: { kind: 'number' } },
    cell: ({ getValue, row }) => (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span>{startsInText(getValue())}</span>
        {row.original.game?.kickoffPrecision === StartPrecision.DATE
          ? <StatusBadge data-testid={`upcoming-start-${row.original.id}-date-only`} tone="warning">{enumLabel('StartPrecision', StartPrecision.DATE)}</StatusBadge>
          : null}
        {row.original.game !== null && row.original.game.kickoffOverrideId !== null
          ? <StatusBadge data-testid={`upcoming-start-${row.original.id}-entered`} tone="info">Entered</StatusBadge>
          : null}
      </span>
    ),
  }),
  columnHelper.accessor((row) => statusText(row), {
    id: 'status',
    header: 'Feed status',
    meta: { info: 'A Game\'s status as the feed sends it; a slot\'s status, from its Matches.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((row) => (row.slot.event === null ? null : enumLabel('SportEventStatus', row.slot.event.status)), {
    id: 'eventStatus',
    header: 'Event status',
    meta: { info: 'The status of the event playing the slot. Blank while no event plays it yet.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((row) => row.slot.covered, {
    id: 'covered',
    header: 'Contest waiting',
    meta: { info: 'Whether a contest open or live covers the slot, so its picks lock at this start.', type: { kind: 'boolean' } },
    cell: ({ getValue }) => (getValue() ? 'Yes' : 'No'),
  }),
  columnHelper.accessor((row) => row.openFindings.map((finding) => enumLabel('ProviderSyncFindingKind', finding.kind)).join(', '), {
    id: 'findings',
    header: 'Findings',
    meta: { info: 'Its open start findings, as the Findings page lists them.', type: { kind: 'text' } },
  }),
];

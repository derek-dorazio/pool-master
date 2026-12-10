import { useMemo, useState } from 'react';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { assertNever, StartWatchAction } from '@poolmaster/shared/domain';
import {
  Chip,
  DataGrid,
  HelpTip,
  PageHeader,
  QueryState,
  RowActionsMenu,
  SectionCard,
  Text,
  formatDateTimeDisplay,
  showToast,
  useDisplayPreferences,
  type RowAction,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { buildSportEventPath } from './manage-navigation';
import { SportsPageTabs } from './sports-page-tabs';
import { EnterKickoffDialog, UpcomingSlotDialog, WaiveStartFindingDialog } from './upcoming-start-dialogs';
import { upcomingStartColumns, upcomingStartLeagueOptions } from './upcoming-starts-columns';
import {
  START_WATCH_BADGE_TONES,
  START_WATCH_CHIP_STATES,
  START_WATCH_ROW_TONES,
  startWatchCounts,
  upcomingStartName,
  upcomingStartRowsOf,
  type UpcomingStartRow,
} from './upcoming-starts-rows';
import { useSyncEventScores, useSyncLeagueSchedule, useUpcomingStartsQuery } from './use-upcoming-starts';

/** The dialog open over the grid, for one line. */
type OpenDialog = { kind: 'kickoff' | 'waive' | 'window' | 'games'; row: UpcomingStartRow };

/**
 * /manage/sports/upcoming-starts (#3067, epic #3063): every synced Season slot and Game posted to
 * start soon, or holding an open start finding, each slot with its Games under it, the red lines
 * (a start missing, or passed with the feed still saying scheduled) pinned to the top. Every fact
 * and action is the API's; the page reads it again each minute. Root admin, desktop only.
 */
export function RootAdminUpcomingStartsPage() {
  const startsQuery = useUpcomingStartsQuery();
  const preferences = useDisplayPreferences();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const rows = useMemo(() => upcomingStartRowsOf(startsQuery.data?.slots ?? []), [startsQuery.data]);
  const columns = useMemo(() => upcomingStartColumns(upcomingStartLeagueOptions(rows)), [rows]);
  const counts = startWatchCounts(rows);
  const queued = (what: string) => () => showToast({ title: `${what} queued`, tone: 'success' });
  const refused = (error: Error) => showToast({ title: extractErrorMessage(error, { fallback: 'We could not queue the sync right now.' }), tone: 'danger' });
  const syncScores = useSyncEventScores({ onSuccess: queued('Live scores sync'), onError: refused });
  const syncSchedule = useSyncLeagueSchedule({ onSuccess: queued('Event list sync'), onError: refused });

  /** The menu item for each action the API offers on the line. */
  const rowAction = (row: UpcomingStartRow, action: StartWatchAction): RowAction | null => {
    const label = enumLabel('StartWatchAction', action);
    const testId = `root-admin-upcoming-start-${row.id}-action-${action}`;
    const event = row.slot.event;
    switch (action) {
      case StartWatchAction.SYNC_SCORES:
        return event === null ? null : { label, testId, onSelect: () => syncScores.mutate(event.id) };
      case StartWatchAction.SYNC_SCHEDULE:
        return { label, testId, onSelect: () => syncSchedule.mutate(row.slot.sportLeague.id) };
      case StartWatchAction.ENTER_KICKOFF:
        return event === null || row.game === null ? null : { label, testId, onSelect: () => setDialog({ kind: 'kickoff', row }) };
      case StartWatchAction.SET_SLOT_WINDOW:
        return { label, testId, onSelect: () => setDialog({ kind: 'window', row }) };
      case StartWatchAction.CONFIRM_SLOT_GAMES:
        return { label, testId, onSelect: () => setDialog({ kind: 'games', row }) };
      case StartWatchAction.WAIVE_FINDING:
        return { label, testId, onSelect: () => setDialog({ kind: 'waive', row }) };
      case StartWatchAction.OPEN_EVENT:
        return event === null ? null : { label: `${label} ›`, testId, to: buildSportEventPath(row.slot.sportLeague.sportUrlSegment, event.id) };
      default:
        return assertNever(action);
    }
  };

  return (
    <section className="space-y-6" data-testid="root-admin-upcoming-starts-page">
      <PageHeader
        tabs={<SportsPageTabs active="upcoming-starts" />}
        testId="root-admin-upcoming-starts-header"
        title="Sports"
        titleAside={(
          <HelpTip label="About upcoming starts" testId="root-admin-upcoming-starts-help">
            Every synced Season slot and Game posted to start in the next two days, the last half
            day&apos;s, and anything holding an open start finding whatever its start. Red lines, pinned to
            the top, need a look now: no start time posted, or a start passed with the feed still
            saying scheduled. Each line&apos;s ⋯ holds what can be done about it. The page reads it again
            every minute.
          </HelpTip>
        )}
      />
      <SectionCard
        padded
        testId="root-admin-upcoming-starts"
        title="Upcoming starts"
      >
        <QueryState
          error={extractErrorMessage(startsQuery.error, { fallback: 'We could not load upcoming starts right now.' })}
          loading="Loading upcoming starts..."
          query={startsQuery}
          testId="root-admin-upcoming-starts-state"
        >
          {(starts) => (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2" data-testid="root-admin-upcoming-starts-chips">
                {START_WATCH_CHIP_STATES.map((state) => (
                  <Chip data-testid={`root-admin-upcoming-starts-chip-${state}`} key={state} tone={START_WATCH_BADGE_TONES[state]}>
                    {`${String(counts.get(state) ?? 0)} ${enumLabel('StartWatchState', state).toLowerCase()}`}
                  </Chip>
                ))}
                <Text as="span" data-testid="root-admin-upcoming-starts-as-of" tone="muted">
                  {`Last read ${formatDateTimeDisplay(starts.asOf, preferences)}`}
                </Text>
              </div>
              <DataGrid
                columns={columns}
                data={rows}
                emptyMessage="Nothing synced starts in the next two days, and no start finding is open."
                filterTestIdPrefix="root-admin-upcoming-starts-filter"
                getRowId={(row) => row.id}
                rowActions={(row) => (
                  <RowActionsMenu
                    actions={row.actions.map((action) => rowAction(row, action)).filter((action) => action !== null)}
                    label={`Actions for ${upcomingStartName(row)}`}
                    testId={`root-admin-upcoming-start-${row.id}-actions`}
                  />
                )}
                rowTestId={(row) => `root-admin-upcoming-start-${row.id}`}
                rowTone={(row) => START_WATCH_ROW_TONES[row.watchState]}
                tableTestId="root-admin-upcoming-starts-table"
                urlKey="upcomingStarts"
              />
            </div>
          )}
        </QueryState>
      </SectionCard>
      {dialog === null ? null : <UpcomingStartDialog dialog={dialog} onClose={() => setDialog(null)} />}
    </section>
  );
}

function UpcomingStartDialog({ dialog, onClose }: { dialog: OpenDialog; onClose: () => void }) {
  const { kind, row } = dialog;
  switch (kind) {
    case 'kickoff':
      return row.game === null || row.slot.event === null
        ? null
        : <EnterKickoffDialog eventId={row.slot.event.id} game={row.game} name={upcomingStartName(row)} onClose={onClose} />;
    case 'waive':
      return <WaiveStartFindingDialog onClose={onClose} row={row} />;
    case 'window':
    case 'games':
      return <UpcomingSlotDialog kind={kind} onClose={onClose} slot={row.slot} />;
    default:
      return assertNever(kind);
  }
}

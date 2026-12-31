import { useMemo, useState } from 'react';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { assertNever, StartWatchAction, StartWatchHorizon } from '@poolmaster/contract';
import {
  DataGrid,
  EnumBadge,
  formatDateTimeDisplay,
  QueryState,
  RowActionsMenu,
  SectionCard,
  showToast,
  Text,
  useDisplayPreferences,
  useListView,
  type ListViews,
  actionOf,
  type ActionData,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { buildSportEventPath } from './manage-navigation';
import { FindingsPageTabs } from './findings-page-tabs';
import { EnterKickoffDialog, UpcomingSlotDialog, WaiveStartFindingDialog } from './upcoming-start-dialogs';
import { upcomingStartColumns, upcomingStartLeagueOptions } from './upcoming-starts-columns';
import {
  START_WATCH_BADGE_STATES,
  START_WATCH_ROW_TONES,
  startWatchCounts,
  upcomingStartName,
  upcomingStartRowsOf,
  type UpcomingStartRow,
} from './upcoming-starts-rows';
import { useSyncEventScores, useSyncLeagueSchedule, useUpcomingStartsQuery } from './use-upcoming-starts';
import { ManagePageHeader } from './manage-page-header';

/** The dialog open over the grid, for one line. */
type OpenDialog = { kind: 'kickoff' | 'waive' | 'window' | 'games'; row: UpcomingStartRow };

/**
 * How far ahead the page reads (#3308), each a read of its own; with nothing in the link, the
 * nearest.
 */
const HORIZON_VIEWS: ListViews<StartWatchHorizon> = {
  label: 'How far ahead',
  param: 'within',
  choices: [horizonView(StartWatchHorizon.NEXT_2_DAYS), horizonView(StartWatchHorizon.NEXT_7_DAYS)],
};

function horizonView(horizon: StartWatchHorizon) {
  return { value: horizon, label: enumLabel('StartWatchHorizon', horizon), testId: `root-admin-starting-soon-horizon-${horizon}` };
}

/**
 * /manage/findings/starting-soon (#3067, epic #3063; #3308): Findings' Starting soon tab, once
 * the Upcoming starts page. Every synced Season slot and Game posted to start within the next 2
 * days, or the next 7, or holding an open start finding, each slot with its Games under it, the
 * red lines (a start missing, or passed with the feed still saying scheduled) pinned to the top.
 * Every fact and action is the API's; the page reads it when it opens and when the admin comes back to it. Root admin, desktop only.
 */
export function RootAdminStartingSoonPage() {
  const horizon = useListView(HORIZON_VIEWS);
  const startsQuery = useUpcomingStartsQuery(horizon);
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
  const rowAction = (row: UpcomingStartRow, action: StartWatchAction): ActionData | null => {
    const label = enumLabel('StartWatchAction', action);
    const testId = `root-admin-upcoming-start-${row.id}-action-${action}`;
    const event = row.slot.event;
    switch (action) {
      // The two syncs still run on the page's own hooks from the row's press: the old form, which the
      // root admin page work moves to `actionOf.runs` with a write definition (#4355).
      case StartWatchAction.SYNC_SCORES:
        return event === null ? null : actionOf.opens({ label, testId, opens: () => syncScores.mutate(event.id) });
      case StartWatchAction.SYNC_SCHEDULE:
        return actionOf.opens({ label, testId, opens: () => syncSchedule.mutate(row.slot.sportLeague.id) });
      case StartWatchAction.ENTER_KICKOFF:
        return event === null || row.game === null ? null : actionOf.opens({ label, testId, opens: () => setDialog({ kind: 'kickoff', row }) });
      case StartWatchAction.SET_SLOT_WINDOW:
        return actionOf.opens({ label, testId, opens: () => setDialog({ kind: 'window', row }) });
      case StartWatchAction.CONFIRM_SLOT_GAMES:
        return actionOf.opens({ label, testId, opens: () => setDialog({ kind: 'games', row }) });
      // The lock dialog (#3080) is front-end phase work: the API offers it, and the menu leaves it out until then.
      case StartWatchAction.ADJUST_LOCK:
        return null;
      case StartWatchAction.WAIVE_FINDING:
        return actionOf.opens({ label, testId, opens: () => setDialog({ kind: 'waive', row }) });
      case StartWatchAction.OPEN_EVENT:
        return event === null ? null : actionOf.goes({ label: `${label} ›`, testId, to: buildSportEventPath(row.slot.sportLeague.sportUrlSegment, event.id) });
      default:
        return assertNever(action);
    }
  };

  return (
    <section className="space-y-6" data-testid="root-admin-starting-soon-page">
      <ManagePageHeader
        tabs={<FindingsPageTabs active="starting-soon" />}
        testId="root-admin-starting-soon-header"
        title="Starting soon"
        help={(
          <>
            Every synced Season slot and Game posted to start in the next 2 days, or the next 7, or
            started lately, and anything
            holding an open start finding whatever its start. Red lines, pinned to
            the top, need a look now: no start time posted, or a start passed with the feed still
            saying scheduled. Each line&apos;s ⋯ holds what can be done about it. The page reads it
            when it opens, after your own changes, and when you come back to this browser tab.
          </>
        )}
        helpLabel="About starting soon"
      />
      <SectionCard
        padded
        testId="root-admin-starting-soon"
        title="Starting soon"
      >
        <QueryState
          error={extractErrorMessage(startsQuery.error, { fallback: 'We could not load what starts soon right now.' })}
          loading="Loading what starts soon..."
          query={startsQuery}
          testId="root-admin-starting-soon-state"
        >
          {(starts) => (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2" data-testid="root-admin-starting-soon-counts">
                {START_WATCH_BADGE_STATES.map((state) => (
                  <span className="inline-flex items-center gap-1" data-testid={`root-admin-starting-soon-count-${state}`} key={state}>
                    <Text variant="strong">{counts.get(state) ?? 0}</Text>
                    <EnumBadge enum="StartWatchState" value={state} />
                  </span>
                ))}
                <Text as="span" data-testid="root-admin-starting-soon-as-of" tone="muted">
                  {`Last read ${formatDateTimeDisplay(starts.asOf, preferences)}`}
                </Text>
              </div>
              <DataGrid
                columns={columns}
                data={rows}
                emptyMessage="Nothing synced starts soon, and no start finding is open."
                rowNoun="page.shared.gridRowStart"
                filterTestIdPrefix="root-admin-starting-soon-filter"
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
                tableTestId="root-admin-starting-soon-table"
                urlKey="upcomingStarts"
                views={HORIZON_VIEWS}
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
        : <EnterKickoffDialog eventId={row.slot.event.id} game={row.game} name={upcomingStartName(row)} onClose={onClose} sport={row.slot.sportLeague.sport} />;
    case 'waive':
      return <WaiveStartFindingDialog onClose={onClose} row={row} />;
    case 'window':
    case 'games':
      return <UpcomingSlotDialog kind={kind} onClose={onClose} slot={row.slot} />;
    default:
      return assertNever(kind);
  }
}

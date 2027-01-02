import { useMemo, useState } from 'react';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { ActivityViewOrder, ActivityWindowOrder, explicitOrderValues, type ActivityView, type ActivityWindow } from '@poolmaster/contract';
import { DataGrid, ErrorState, FilterPicker, LoadingState } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { activityColumns } from './activity-columns';
import { ActivityJobDialog } from './activity-job-dialog';
import { SyncRunByIdDialog } from './sync-run-by-id-dialog';
import type { ActivityState } from './use-activity';

/** What the grid has open: one job's dialog, or a sync run that job ran. */
type Opened = { jobId: string } | { syncRunId: string } | null;

/**
 * The one Activity grid (#1887): every background job in its window, one row each, sorted and
 * filtered from its headers, opening on the API's default window and view (failures, syncs and
 * jobs people started), with every job one pick away. The root admin Activity page shows it
 * unscoped; a sport league's and an event's Activity tabs show it scoped to theirs, with the
 * columns every row shares left out. A row's ⤢ opens the job's dialog. No paging: a
 * longer window reads further back.
 */
export function ActivityGrid({ activity }: { activity: ActivityState }) {
  const { scope, query, setView, setWindow } = activity;
  const [opened, setOpened] = useState<Opened>(null);
  // Keyed on what the scope is, not on the object, which a caller may build afresh each render.
  const scopeKind = scope === null ? 'all' : 'sportEventId' in scope ? 'event' : 'league';
  const columns = useMemo(
    () => activityColumns({ showSportLeague: scopeKind === 'all', showEvent: scopeKind !== 'event' }),
    [scopeKind],
  );
  const jobs = query.data?.jobs ?? [];
  const openJob = opened !== null && 'jobId' in opened ? jobs.find((job) => job.id === opened.jobId) : undefined;

  return (
    <div className="space-y-3" data-testid="activity-grid">
      {query.isError ? (
        <ErrorState
          body={extractErrorMessage(query.error, { fallback: 'We could not load Activity right now.' })}
          onRetry={() => void query.refetch()}
          size="inline"
          testId="activity-grid-error"
        />
      ) : null}
      {query.isPending && query.fetchStatus === 'fetching' ? <LoadingState body="Loading activity..." size="inline" /> : null}
      {query.data === undefined ? null : (
        // The view and the window the API answered: its defaults until the admin picks another.
        <>
          <FilterPicker
            label="Jobs shown"
            onChange={(value) => setView(value as ActivityView)}
            options={explicitOrderValues(ActivityViewOrder).map((view) => ({ value: view, label: enumLabel('ActivityView', view) }))}
            testId="activity-grid-view"
            value={query.data.view}
          />
          <FilterPicker
            label="Queued"
            onChange={(value) => setWindow(value as ActivityWindow)}
            options={explicitOrderValues(ActivityWindowOrder).map((window) => ({ value: window, label: enumLabel('ActivityWindow', window) }))}
            testId="activity-grid-window"
            value={query.data.window}
          />
        </>
      )}
      <DataGrid
        columns={columns}
        data={jobs}
        emptyMessage="No jobs match these filters."
        rowNoun="page.shared.gridRowJob"
        filterTestIdPrefix="activity-grid-filter"
        getRowId={(job) => job.id}
        openRowDialog={(job) => setOpened({ jobId: job.id })}
        rowTestId={(job) => `activity-job-${job.id}`}
        tableTestId="activity-grid-table"
        urlKey="activity"
      />
      {openJob ? (
        <ActivityJobDialog
          job={openJob}
          onClose={() => setOpened(null)}
          onOpenSyncRun={(syncRunId) => setOpened({ syncRunId })}
        />
      ) : null}
      {opened !== null && 'syncRunId' in opened ? (
        <SyncRunByIdDialog onClose={() => setOpened(null)} syncRunId={opened.syncRunId} />
      ) : null}
    </div>
  );
}

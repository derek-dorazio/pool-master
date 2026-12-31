import { useMemo, useState } from 'react';
import { DataGrid, QueryState, SectionCard, type DataGridViews } from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { FindingsPageTabs } from './findings-page-tabs';
import { syncFindingColumns, syncFindingLeagueOptions } from './sync-finding-columns';
import { SyncFindingDialog } from './sync-finding-dialog';
import { SyncFindingRowActions } from './sync-finding-row-actions';
import { FINDINGS_SHOW_ALL, FINDINGS_SHOW_PARAM, SYNC_FINDINGS_GRID_KEY } from './sync-findings-links';
import { useSyncFindingsQuery } from './use-sync-findings';
import { ManagePageHeader } from './manage-page-header';

/** What needs an action, as the API marks it, or everything, the information-only findings too. */
const FINDING_VIEWS: DataGridViews<ProviderSyncFindingDto> = {
  label: 'Findings to show',
  param: FINDINGS_SHOW_PARAM,
  choices: [
    { value: 'needs-action', label: 'Needs action', testId: 'root-admin-sync-findings-view-needs-action', empty: 'Nothing needs an action now.' },
    { value: FINDINGS_SHOW_ALL, label: 'Show everything', testId: 'root-admin-sync-findings-view-all', empty: 'The sync has found nothing that needs a look.' },
  ],
  shows: (finding, view) => view === FINDINGS_SHOW_ALL || finding.needsAction,
};

/**
 * /manage/findings (#1999, #3308): Findings' Open tab, the root admin's start page. Every sync
 * finding across every sport league in one grid, errors first as the API orders them, showing
 * those that need an action (as the API marks them) until the admin shows everything. Each row
 * carries the actions the API offers, closed in the row; ⤢ opens its dialog with its details.
 * Root admin, desktop only.
 */
export function RootAdminSyncFindingsPage() {
  const findingsQuery = useSyncFindingsQuery();
  const [openFindingId, setOpenFindingId] = useState<string | null>(null);
  // poolmaster-allow-list-lookup: the findings list is read whole and held in the cache
  const openFinding = findingsQuery.data?.find((finding) => finding.id === openFindingId);
  const columns = useMemo(() => syncFindingColumns(syncFindingLeagueOptions(findingsQuery.data ?? [])), [findingsQuery.data]);

  return (
    <section className="space-y-6" data-testid="root-admin-sync-findings-page">
      <ManagePageHeader
        tabs={<FindingsPageTabs active="open" />}
        testId="root-admin-sync-findings-header"
        title="Findings"
        help={(
          <>
            What needs you, errors first: a participant the feed sent that nothing maps, a sync that
            failed, a provider set up wrongly. Each one is raised once and updated each time the
            sync sees it. Close it in its row with the action it offers, or open it for its
            details. Information-only findings are hidden until you show everything. Resolved
            findings are cleared after a while; open and waived ones are kept.
          </>
        )}
        helpLabel="About findings"
      />
      <SectionCard padded testId="root-admin-sync-findings" title="Open">
        <QueryState
          error={extractErrorMessage(findingsQuery.error, { fallback: 'We could not load the findings right now.' })}
          loading="Loading findings..."
          query={findingsQuery}
          testId="root-admin-sync-findings-state"
        >
          {(findings) => (
            <DataGrid
              columns={columns}
              data={findings}
              emptyMessage="No findings match these filters."
              rowNoun="page.shared.gridRowFinding"
              filterTestIdPrefix="root-admin-sync-findings-filter"
              getRowId={(finding) => finding.id}
              openRowDialog={(finding) => setOpenFindingId(finding.id)}
              rowActions={(finding) => <SyncFindingRowActions finding={finding} />}
              rowTestId={(finding) => `root-admin-sync-finding-${finding.id}`}
              tableTestId="root-admin-sync-findings-table"
              urlKey={SYNC_FINDINGS_GRID_KEY}
              views={FINDING_VIEWS}
            />
          )}
        </QueryState>
      </SectionCard>
      {openFinding ? <SyncFindingDialog finding={openFinding} onClose={() => setOpenFindingId(null)} /> : null}
    </section>
  );
}

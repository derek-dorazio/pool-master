import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { DataGrid, HelpTip, PageHeader, QueryState, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { FindingsPageTabs } from './findings-page-tabs';
import { syncFindingColumns, syncFindingLeagueOptions } from './sync-finding-columns';
import { SyncFindingDialog } from './sync-finding-dialog';
import { SyncFindingRowActions } from './sync-finding-row-actions';
import { FINDINGS_SHOW_ALL, FINDINGS_SHOW_PARAM, SYNC_FINDINGS_GRID_KEY } from './sync-findings-links';
import { useSyncFindingCountsQuery, useSyncFindingsQuery } from './use-sync-findings';

const NEEDS_ACTION_VIEW = 'needs-action';

/**
 * /manage/findings (#1999, #3308): Findings' Open tab, the root admin's start page. Every sync
 * finding across every sport league in one grid, errors first as the API orders them, showing
 * those that need an action (as the API marks them) until the admin shows everything. Each row
 * carries the actions the API offers, closed in the row; ⤢ opens its dialog with its details.
 * Root admin, desktop only.
 */
export function RootAdminSyncFindingsPage() {
  const findingsQuery = useSyncFindingsQuery();
  const countsQuery = useSyncFindingCountsQuery();
  const [searchParams, setSearchParams] = useSearchParams();
  const showAll = searchParams.get(FINDINGS_SHOW_PARAM) === FINDINGS_SHOW_ALL;
  const [openFindingId, setOpenFindingId] = useState<string | null>(null);
  // poolmaster-allow-list-lookup: the findings list is read whole and held in the cache
  const openFinding = findingsQuery.data?.find((finding) => finding.id === openFindingId);
  const columns = useMemo(() => syncFindingColumns(syncFindingLeagueOptions(findingsQuery.data ?? [])), [findingsQuery.data]);

  /** Shows everything, or only what needs an action, keeping the grid's own filters in the link. */
  const chooseView = (view: string) => setSearchParams((current) => {
    const params = new URLSearchParams(current);
    if (view === FINDINGS_SHOW_ALL) params.set(FINDINGS_SHOW_PARAM, FINDINGS_SHOW_ALL);
    else params.delete(FINDINGS_SHOW_PARAM);
    return params;
  });

  return (
    <section className="space-y-6" data-testid="root-admin-sync-findings-page">
      <PageHeader
        tabs={<FindingsPageTabs active="open" />}
        testId="root-admin-sync-findings-header"
        title="Findings"
        titleAside={(
          <HelpTip label="About findings" testId="root-admin-sync-findings-help">
            What needs you, errors first: a participant the feed sent that nothing maps, a sync that
            failed, a provider set up wrongly. Each one is raised once and updated each time the
            sync sees it. Close it in its row with the action it offers, or open it for its
            details. Information-only findings are hidden until you show everything. Resolved
            findings are cleared after a while; open and waived ones are kept.
          </HelpTip>
        )}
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
              data={showAll ? findings : findings.filter((finding) => finding.needsAction)}
              emptyMessage={showAll ? 'The sync has found nothing that needs a look.' : 'Nothing needs an action now.'}
              filterTestIdPrefix="root-admin-sync-findings-filter"
              getRowId={(finding) => finding.id}
              openRowDialog={(finding) => setOpenFindingId(finding.id)}
              rowActions={(finding) => <SyncFindingRowActions finding={finding} />}
              rowTestId={(finding) => `root-admin-sync-finding-${finding.id}`}
              tableTestId="root-admin-sync-findings-table"
              urlKey={SYNC_FINDINGS_GRID_KEY}
              views={{
                label: 'Findings to show',
                onChange: chooseView,
                options: [
                  {
                    value: NEEDS_ACTION_VIEW,
                    label: 'Needs action',
                    testId: 'root-admin-sync-findings-view-needs-action',
                    ...(countsQuery.data === undefined ? {} : { count: countsQuery.data }),
                  },
                  { value: FINDINGS_SHOW_ALL, label: 'Show everything', testId: 'root-admin-sync-findings-view-all' },
                ],
                value: showAll ? FINDINGS_SHOW_ALL : NEEDS_ACTION_VIEW,
              }}
            />
          )}
        </QueryState>
      </SectionCard>
      {openFinding ? <SyncFindingDialog finding={openFinding} onClose={() => setOpenFindingId(null)} /> : null}
    </section>
  );
}

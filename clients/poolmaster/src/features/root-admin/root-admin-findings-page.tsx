import { useMemo, useState } from 'react';
import { ProviderSyncFindingSeverityOrder, ProviderSyncFindingStatus, ProviderSyncFindingStatusOrder } from '@poolmaster/contract';
import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { HelpTip, ListPage, type DataGridColumns, type DataGridOption } from '@/features/shared/ui';
import { listFindingsOptions, type ListFindingsResponse } from '@/lib/api';
import { FindingActionDialog } from './finding-action-dialog';
import { FindingsRowDialog } from './findings-row-dialog';
import { findingsRowActions, type OpenedFinding } from './findings-row-actions';
import { rowDetailOf, rowKindLabel, rowKindOf, rowSubjectOf, type FindingsRow } from './findings-row-text';
import { sportLeagueFilterOptions } from './sport-league-filter-options';
import { FINDINGS_GRID_KEY, FINDINGS_LEAGUE_COLUMN, FINDINGS_SHOW_ALL, FINDINGS_SHOW_PARAM } from './sync-findings-links';

const findings = { ...listFindingsOptions(), select: ({ rows }: ListFindingsResponse) => rows };

/** The sport leagues the rows name, by name: the Sport league column's filter and its words. */
const findingLeagues = {
  ...listFindingsOptions(),
  select: ({ rows }: ListFindingsResponse) => sportLeagueFilterOptions(rows.flatMap(({ sportLeague }) => sportLeague ?? [])),
};
const NO_LEAGUES: DataGridOption[] = [];

/** What needs an action, as the API marks it, or everything, the information-only findings too. */
const VIEWS = {
  label: displayString('page.rootAdmin.findingsViews'),
  param: FINDINGS_SHOW_PARAM,
  choices: [
    { value: 'needs-action', label: displayString('page.rootAdmin.findingsNeedsAction'), testId: 'root-admin-sync-findings-view-needs-action', empty: displayString('page.rootAdmin.findingsNeedsActionNone') },
    { value: FINDINGS_SHOW_ALL, label: displayString('page.rootAdmin.findingsShowAll'), testId: 'root-admin-sync-findings-view-all', empty: displayString('page.rootAdmin.findingsShowAllNone') },
  ],
  shows: (row: FindingsRow, view: string) => view === FINDINGS_SHOW_ALL || row.needsAction,
} as const;

/** The columns, for the sport leagues the rows name. That column holds the league's id, so two leagues of one name stay apart. */
const columnsFor = (leagues: readonly DataGridOption[]): DataGridColumns<FindingsRow> => [
  {
    accessorKey: 'severity',
    header: displayString('page.rootAdmin.findingsSeverity'),
    meta: { info: displayString('page.rootAdmin.findingsSeverityInfo'), type: { kind: 'status', enumName: 'ProviderSyncFindingSeverity', order: ProviderSyncFindingSeverityOrder } },
  },
  {
    id: 'kind',
    accessorFn: rowKindOf,
    header: displayString('page.rootAdmin.findingsKind'),
    meta: { info: displayString('page.rootAdmin.findingsKindInfo'), type: { kind: 'enum', label: rowKindLabel } },
  },
  {
    id: 'subject',
    accessorFn: rowSubjectOf,
    header: displayString('page.rootAdmin.findingsWhat'),
    meta: { info: displayString('page.rootAdmin.findingsWhatInfo'), type: { kind: 'name', detail: rowDetailOf } },
  },
  {
    id: FINDINGS_LEAGUE_COLUMN,
    accessorFn: (row) => row.sportLeague?.id ?? null,
    header: displayString('page.rootAdmin.findingsSportLeague'),
    meta: { info: displayString('page.rootAdmin.findingsSportLeagueInfo'), type: { kind: 'enum', values: leagues } },
  },
  {
    id: 'event',
    accessorFn: ({ sportEvent }) => (sportEvent === null ? displayString('page.rootAdmin.findingsNoEvent') : eventNameLabel(sportEvent)),
    header: displayString('page.rootAdmin.findingsEvent'),
    meta: { info: displayString('page.rootAdmin.findingsEventInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'status',
    header: displayString('page.rootAdmin.findingsStatus'),
    meta: {
      info: displayString('page.rootAdmin.findingsStatusInfo'),
      type: { kind: 'status', enumName: 'ProviderSyncFindingStatus', order: ProviderSyncFindingStatusOrder, initial: [ProviderSyncFindingStatus.OPEN] },
    },
  },
  {
    accessorKey: 'at',
    header: displayString('page.rootAdmin.findingsLastSeen'),
    meta: { info: displayString('page.rootAdmin.findingsLastSeenInfo'), type: { kind: 'datetime', direction: 'past' } },
  },
];

/**
 * Manage › Findings, the root admin's start page (#3308, #3309): what the syncs found, the jobs that
 * failed for good and the kinds of email we could not send, in the API's order, showing what needs an
 * action until everything is asked for. A row opens its details; its "⋯" holds what can be done
 * about it. Root admin, desktop only.
 */
export function RootAdminFindingsPage() {
  const [opened, setOpened] = useState<OpenedFinding | null>(null);
  const { data: leagues = NO_LEAGUES } = useQuery(findingLeagues);
  const columns = useMemo(() => columnsFor(leagues), [leagues]);
  return (
    <>
      <ListPage
        columns={columns}
        failed={displayString('page.rootAdmin.findingsFailed')}
        header={{
          title: displayString('page.pageNames.manageFindings'),
          titleAside: (
            <HelpTip label={displayString('page.rootAdmin.findingsHelpLabel')} testId="root-admin-sync-findings-help">
              {displayString('page.rootAdmin.findingsHelp')}
            </HelpTip>
          ),
        }}
        loading={displayString('page.rootAdmin.findingsLoading')}
        read={findings}
        row={{ dialog: (rowId, close) => <FindingsRowDialog key={rowId} onClose={close} rowId={rowId} /> }}
        rowActions={(row) => findingsRowActions(row, setOpened)}
        rowId={({ rowId }) => rowId}
        rowName={rowSubjectOf}
        rowNoun="page.shared.gridRowFinding"
        testId="root-admin-sync-findings"
        urlKey={FINDINGS_GRID_KEY}
        views={VIEWS}
      />
      {opened === null ? null : <FindingActionDialog onClose={() => setOpened(null)} opened={opened} />}
    </>
  );
}

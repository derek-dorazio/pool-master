import { enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { createColumnHelper } from '@tanstack/react-table';
import { ProviderSyncFindingKindOrder, ProviderSyncFindingSeverityOrder, ProviderSyncFindingStatus, ProviderSyncFindingStatusOrder, type ProviderSyncFindingKind, type ProviderSyncFindingSeverity } from '@poolmaster/contract';
import { StatusBadge, Text, type DataGridOption } from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { sportLeagueFilterOptions } from './sport-league-filter-options';
import { SYNC_FINDING_SEVERITY_TONES, SYNC_FINDING_STATUS_TONES, syncFindingReason, syncFindingSubject } from './sync-finding-labels';
import { ResettleQueuedAt } from './resettle-queued-at';

const columnHelper = createColumnHelper<ProviderSyncFindingDto>();

/** The grid's id for the Sport league column, which the Sports page's Findings links filter on. */
export const SYNC_FINDING_LEAGUE_COLUMN = 'sportLeague';

/**
 * The sport leagues the findings name, by name: the Sport league column's filter options and sort
 * order. The column holds the league's id, so two leagues of one name stay apart.
 */
export function syncFindingLeagueOptions(findings: readonly ProviderSyncFindingDto[]): DataGridOption[] {
  return sportLeagueFilterOptions(findings.map((finding) => finding.sportLeague));
}

/**
 * Findings' Open tab columns (#1999, #3308), each explained behind its (i), for the leagues the
 * findings name: Severity and Kind apart, so errors sort first; the league with its event under
 * it; what it is about with why it was raised; its status; and how long it has been open.
 */
export const syncFindingColumns = (leagues: readonly DataGridOption[]) => [
  columnHelper.accessor('severity', {
    header: 'Severity',
    meta: {
      info: 'Error: synced data is wrong or missing until someone acts, and it raises the alarm. Warning: something the sync skipped. Info: something it left alone on purpose, hidden until you show everything.',
      type: { kind: 'enum', order: ProviderSyncFindingSeverityOrder, label: (severity) => enumLabel('ProviderSyncFindingSeverity', severity as ProviderSyncFindingSeverity) },
    },
    cell: ({ getValue }) => (
      <StatusBadge tone={SYNC_FINDING_SEVERITY_TONES[getValue()]}>{enumLabel('ProviderSyncFindingSeverity', getValue())}</StatusBadge>
    ),
  }),
  columnHelper.accessor('kind', {
    header: 'Kind',
    meta: {
      info: 'What the sync found.',
      type: { kind: 'enum', order: ProviderSyncFindingKindOrder, label: (kind) => enumLabel('ProviderSyncFindingKind', kind as ProviderSyncFindingKind) },
    },
    cell: ({ getValue }) => enumLabel('ProviderSyncFindingKind', getValue()),
  }),
  columnHelper.accessor((finding) => finding.sportLeague.id, {
    id: SYNC_FINDING_LEAGUE_COLUMN,
    header: 'Sport league · Event',
    meta: { info: 'The sport league it is about, which every finding has, and under it the event, when it names one.', type: { kind: 'enum', values: leagues } },
    cell: ({ row }) => (
      <span className="flex flex-col">
        <span>{row.original.sportLeague.name}</span>
        {row.original.sportEvent === null ? null : <Text as="span" tone="muted">{eventNameLabel(row.original.sportEvent)}</Text>}
      </span>
    ),
  }),
  columnHelper.accessor((finding) => syncFindingSubject(finding), {
    id: 'subject',
    header: 'What',
    meta: { info: 'What the feed sent that nothing maps, with the feed\'s name for it, or the event or provider it is about; under it, why the sync raised it.', type: { kind: 'text' } },
    cell: ({ getValue, row }) => {
      const reason = syncFindingReason(row.original);
      return (
        <span className="flex flex-col">
          <span>{getValue() ?? '—'}</span>
          {reason === null ? null : <Text as="span" tone="muted">{reason}</Text>}
          {row.original.resettleQueuedAt === null ? null : (
            <Text as="span" tone="muted"><ResettleQueuedAt at={row.original.resettleQueuedAt} testId={`sync-finding-${row.original.id}-resettle-queued`} /></Text>
          )}
        </span>
      );
    },
  }),
  columnHelper.accessor('status', {
    header: 'Status',
    meta: {
      info: 'Open until resolved (fixed by an admin; a missing webhook secret also resolves once it is set) or waived (accepted, with a note). A resolved finding opens again if the sync sees it again; a waived one stays waived.',
      type: {
        kind: 'enum',
        order: ProviderSyncFindingStatusOrder,
        label: (status) => enumLabel('ProviderSyncFindingStatus', status as ProviderSyncFindingStatus),
        initial: [ProviderSyncFindingStatus.OPEN],
      },
    },
    cell: ({ getValue }) => (
      <StatusBadge tone={SYNC_FINDING_STATUS_TONES[getValue()]}>{enumLabel('ProviderSyncFindingStatus', getValue())}</StatusBadge>
    ),
  }),
  columnHelper.accessor('firstSeenAt', {
    header: 'Open since',
    meta: { info: 'When the sync first raised it, in your time zone. Its dialog says when it last saw it and how often.', type: { kind: 'datetime', direction: 'past' } },
  }),
];

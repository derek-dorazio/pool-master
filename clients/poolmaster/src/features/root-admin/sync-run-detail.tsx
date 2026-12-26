import {
  EmptyState,
  ExpandableRow,
  FactList,
  Heading,
  QueryState,
  StatusBadge,
  Text,
  type StatusBadgeProps,
} from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { enumLabel } from '@poolmaster/contract/display-strings';
import type { SyncWriteSubject } from '@poolmaster/contract';
import { syncRunOutcomeText } from './sync-run-outcome-text';
import { extractErrorMessage } from '@/lib/errors';
import {
  buildStatsSummary,
  formatJsonPayload,
  type ProviderSyncRun,
  type ProviderSyncRunDetail,
  type ProviderSyncRunDetails,
} from './root-admin-sync-utils';

type WriteDisposition = NonNullable<ProviderSyncRunDetails['writeDiagnostics']>['rows'][number]['disposition'];

/** A row the sync left alone reads quietly; one it wrote stands out. */
const DISPOSITION_TONES = {
  UNCHANGED: 'neutral',
  CREATED: 'warning',
  UPDATED: 'warning',
  DELETED: 'warning',
  // A root admin's override the write met (#3281): left standing reads quietly, closed or replaced stands out.
  HELD: 'neutral',
  ENTRY_AGREED: 'neutral',
  ENTRY_REPLACED: 'warning',
  // A field row withdrawn is a write; a provider row nothing of ours holds is worth a look (#3283).
  WITHDRAWN: 'warning',
  NOT_MATCHED: 'warning',
  // A row of a championship year that is over: left as it stands (#4017).
  YEAR_CLOSED: 'neutral',
} as const satisfies Record<WriteDisposition, StatusBadgeProps['tone']>;

/** One row a sync wrote (or left alone), with the JSON behind it. */
export type SyncRunEvidenceRow = {
  /** The row's place in the run's list: the list is the run's stored snapshot, shown as stored, so the place names it on screen and nothing else. */
  position: number;
  disposition: WriteDisposition;
  entityType: SyncWriteSubject;
  identifier: string;
  name: string;
  providerCode: string;
  eventId: string;
  participantId: string;
  detailsPayload: unknown;
};

/** A payload the run captured; `payload` is null when the run kept none of that kind. */
type CapturedPayload = { key: string; label: string; payload: unknown };

/** The run's details read, as `QueryState` takes it. */
type DetailQuery = {
  data: ProviderSyncRunDetail | undefined;
  error: unknown;
  isError: boolean;
  refetch: () => unknown;
};

function JsonBlock({ value }: { value: unknown }) {
  return <pre className="whitespace-pre-wrap break-words px-4 py-3">{formatJsonPayload(value)}</pre>;
}

/**
 * The body of a sync run's detail dialog: what the run did (its outcome and counts), each row
 * it changed with that row's JSON a click away, and each payload it captured. Every drill-down
 * opens in place, so no second dialog stacks on this one.
 */
export function SyncRunDetail({
  detailQuery,
  evidenceEmptyMessage,
  evidenceRows,
  payloads,
  run,
}: {
  detailQuery: DetailQuery;
  evidenceEmptyMessage: string;
  evidenceRows: readonly SyncRunEvidenceRow[];
  payloads: readonly CapturedPayload[];
  run: ProviderSyncRun;
}) {
  const stats = buildStatsSummary(run);
  const captured = payloads.filter((entry) => entry.payload !== null && entry.payload !== undefined);

  return (
    <div className="space-y-5" data-testid="root-admin-sync-run-detail">
      <div className="space-y-2">
        <Text as="p" variant="strong">{upperFirst(syncRunOutcomeText(run))}</Text>
      </div>

      {stats.length > 0 ? (
        <FactList
          facts={stats.map((stat) => ({ id: stat.key, label: stat.label, value: stat.value }))}
          testId="root-admin-sync-run-stats"
        />
      ) : (
        <EmptyState body="No sync stats were captured for this run." size="plain" />
      )}

      <section className="space-y-2">
        <Heading level={3} variant="label">Changes</Heading>
        <QueryState
          error={extractErrorMessage(detailQuery.error, { fallback: 'We could not load this run\'s details right now.' })}
          loading="Loading details..."
          query={detailQuery}
          testId="root-admin-sync-run-changes"
        >
          {() => (evidenceRows.length > 0 ? (
            <div className="divide-y divide-border rounded-lg border border-border" data-testid="root-admin-sync-detail-rows">
              {evidenceRows.map((row) => (
                <ExpandableRow
                  key={row.position}
                  label={`JSON for ${enumLabel('SyncWriteDisposition', row.disposition)} ${enumLabel('SyncWriteSubject', row.entityType)} ${row.name}`}
                  summary={(
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={DISPOSITION_TONES[row.disposition]}>{enumLabel('SyncWriteDisposition', row.disposition)}</StatusBadge>
                      <Text variant="strong">{enumLabel('SyncWriteSubject', row.entityType)}</Text>
                      <Text>{row.name}</Text>
                      <Text variant="meta">{row.identifier}</Text>
                    </span>
                  )}
                >
                  <JsonBlock value={row.detailsPayload} />
                </ExpandableRow>
              ))}
            </div>
          ) : (
            <EmptyState body={evidenceEmptyMessage} size="plain" testId="root-admin-sync-detail-empty" />
          ))}
        </QueryState>
      </section>

      <section className="space-y-2">
        <Heading level={3} variant="label">Payloads</Heading>
        {captured.length > 0 ? (
          <div className="divide-y divide-border rounded-lg border border-border">
            {captured.map((entry) => (
              <ExpandableRow
                key={entry.key}
                label={entry.label}
                summary={<Text>{entry.label}</Text>}
                testId={`root-admin-sync-payload-${entry.key}`}
              >
                <JsonBlock value={entry.payload} />
              </ExpandableRow>
            ))}
          </div>
        ) : (
          <EmptyState body="No job or provider payload was captured for this run." size="plain" />
        )}
      </section>
    </div>
  );
}

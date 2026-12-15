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
  ENTRY_RELEASED: 'warning',
} as const satisfies Record<WriteDisposition, StatusBadgeProps['tone']>;

/** One row a sync wrote (or left alone), with the JSON behind it. */
export type SyncRunEvidenceRow = {
  id: string;
  disposition: WriteDisposition;
  entityType: string;
  identifier: string;
  name: string;
  providerId: string;
  eventId: string;
  participantId: string;
  detailsPayload: unknown;
};

/** A payload the run captured; `payload` is null when the run kept none of that kind. */
type CapturedPayload = { key: string; label: string; payload: unknown };

/** The run's details read, as `QueryState` takes it. */
type DetailQuery = {
  data: ProviderSyncRunDetail | undefined;
  error: Error | null;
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
                  key={row.id}
                  label={`JSON for ${row.disposition} ${row.entityType} ${row.name}`}
                  summary={(
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={DISPOSITION_TONES[row.disposition]}>{row.disposition}</StatusBadge>
                      <Text variant="strong">{row.entityType}</Text>
                      <Text>{row.name}</Text>
                      <Text variant="meta">{row.identifier}</Text>
                    </span>
                  )}
                  testId={`root-admin-sync-detail-row-${row.id}`}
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

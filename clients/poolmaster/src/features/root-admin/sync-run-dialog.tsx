import { useMemo } from 'react';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { ReadOnlyDetailModal } from '@/features/shared/ui';
import { useProviderSyncRunQuery } from './use-provider-sync-run-query';
import { PRODUCT_NAME, ProviderSyncRunStatus } from '@poolmaster/contract';
import {
  formatJsonPayload,
  getDetailsSection,
  type ProviderSyncRun,
} from './root-admin-sync-utils';
import { SyncRunDetail } from './sync-run-detail';
import { buildRunEvidenceRows, formatEventValue } from './sync-run-status';

/** A sync run opened from Recent runs: its facts, then what it did, changed and captured. */
export function SyncRunDialog({
  onClose,
  run,
}: {
  onClose: () => void;
  run: ProviderSyncRun;
}) {
  // The list carries each run's outcome only; its detailed diagnostics load when it is opened (#1174).
  const runDetailQuery = useProviderSyncRunQuery(run.id);
  const runDetails = runDetailQuery.data?.details;

  const evidenceRows = useMemo(() => buildRunEvidenceRows(runDetails), [runDetails]);
  const providerPayload = getDetailsSection(runDetails, 'providerPayload');
  const jobPayload = getDetailsSection(runDetails, 'jobPayload');
  const evidenceEmptyMessage = runDetails === null
    ? run.status === ProviderSyncRunStatus.SUBMITTED
      ? 'This run hasn\'t started yet, so it has no details.'
      : 'Detailed diagnostics are kept for 30 days. None are stored for this run.'
    : [
        `No ${PRODUCT_NAME} rows changed in this sync.`,
        providerPayload?.rawCaptured === true ? 'Open the provider payload below to see what the provider sent.' : null,
      ].filter(Boolean).join(' ');

  return (
    <ReadOnlyDetailModal
      copyText={formatJsonPayload({ run, details: runDetails ?? null })}
      description="What the run did, what it changed, and the payloads it captured."
      detailContent={(
        <SyncRunDetail
          // One run's rows are keyed by their place in its list: a new run starts the rows afresh.
          key={run.id}
          detailQuery={runDetailQuery}
          evidenceEmptyMessage={evidenceEmptyMessage}
          evidenceRows={evidenceRows}
          payloads={[
            { key: 'job', label: 'Job payload', payload: jobPayload },
            { key: 'provider', label: 'Provider payload', payload: providerPayload },
          ]}
          run={run}
        />
      )}
      details={[
        { id: 'status', label: 'Status', value: enumLabel('ProviderSyncRunStatus', run.status) },
        { id: 'kind', label: 'Sync', value: enumLabel('ProviderSyncKind', run.kind) },
        { id: 'trigger', label: 'Trigger', value: enumLabel('JobTrigger', run.trigger) },
        { id: 'errors', label: 'Errors', value: String(run.errorCount) },
        { id: 'sport', label: 'Sport', value: run.sport },
        { id: 'event', label: 'Event', value: formatEventValue(run.eventId) },
        { id: 'provider', label: 'Provider', value: run.providerName },
      ]}
      onCancel={onClose}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      testId="root-admin-sync-payload-modal"
      title="Sync run details"
    />
  );
}

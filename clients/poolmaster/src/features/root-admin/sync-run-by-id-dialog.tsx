import { ErrorState, LoadingState, ReadOnlyDetailModal } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { useProviderSyncRunQuery } from './use-provider-sync-run-query';
import { SyncRunDialog } from './sync-run-dialog';

/**
 * A sync run opened by its id, from a page that names a run without holding it (the Sports page's
 * Sync issues): the run's own dialog once it has loaded, and a short dialog saying so until then.
 */
export function SyncRunByIdDialog({ onClose, syncRunId }: { onClose: () => void; syncRunId: string }) {
  const runQuery = useProviderSyncRunQuery(syncRunId);

  if (runQuery.data) {
    return <SyncRunDialog onClose={onClose} run={runQuery.data} />;
  }
  return (
    <ReadOnlyDetailModal
      detailContent={runQuery.isError ? (
        <ErrorState
          body={extractErrorMessage(runQuery.error, { fallback: 'We could not load this sync run right now.' })}
          onRetry={() => void runQuery.refetch()}
          size="plain"
        />
      ) : <LoadingState body="Loading sync run..." size="plain" />}
      onCancel={onClose}
      // Opened from outside, so the one change the dialog reports is a close.
      onOpenChange={onClose}
      open
      size="sm"
      testId="root-admin-sync-run-by-id"
      title="Sync run"
    />
  );
}

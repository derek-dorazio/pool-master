import { Text } from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { useSyncFindingActions } from './use-sync-finding-actions';

/**
 * A finding's actions in its row on Findings' Open tab (#3308): each action the API offers, as
 * the same button its dialog shows, opening the same confirm (`useSyncFindingActions`), so a
 * finding is closed where it is listed.
 */
export function SyncFindingRowActions({ finding }: { finding: ProviderSyncFindingDto }) {
  const testId = `root-admin-sync-finding-${finding.id}-action`;
  const { partsOf, dialogs, errorText } = useSyncFindingActions(finding, testId);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex flex-wrap items-center justify-end gap-1">
        {finding.actions.map((action) => <span key={action}>{partsOf(action).control}</span>)}
      </span>
      {errorText === null ? null : <Text as="span" data-testid={`${testId}-error`} tone="danger">{errorText}</Text>}
      {dialogs}
    </span>
  );
}

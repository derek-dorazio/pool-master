import { enumLabel } from '@poolmaster/contract/display-strings';
import type { ProviderSyncRunDto } from '@/lib/api';

/**
 * A sync run's outcome as one line (#2095), worded here from the codes and counts the API sends:
 * how it ended, why when its status alone does not say, what it changed, and its error.
 */
export function syncRunOutcomeText(run: Pick<ProviderSyncRunDto, 'status' | 'outcomeCode' | 'errorMessage' | 'changedCount'>): string {
  return [
    enumLabel('ProviderSyncRunStatus', run.status),
    run.outcomeCode === null ? null : enumLabel('ProviderSyncRunOutcomeCode', run.outcomeCode),
    run.changedCount === null ? null : `${String(run.changedCount)} changed`,
    run.errorMessage,
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

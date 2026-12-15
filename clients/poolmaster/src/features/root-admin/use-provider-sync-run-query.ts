import { useQuery, type QueryKey } from '@tanstack/react-query';
import { getProviderSyncRunOptions, getProviderSyncRunQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** Every sync run's details (there is no run list): Run event sync rereads them so an open run's details refresh. */
export function providerSyncRunReads(): QueryKey[] {
  return [readsOf(getProviderSyncRunQueryKey)];
}

/** One sync run with its diagnostics: the one read both sync run dialogs share (#1174). */
export function useProviderSyncRunQuery(syncRunId: string) {
  return useQuery({ ...getProviderSyncRunOptions({ path: { syncRunId } }), retry: false });
}

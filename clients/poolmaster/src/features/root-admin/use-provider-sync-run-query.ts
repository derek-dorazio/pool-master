import { useQuery } from '@tanstack/react-query';
import { getProviderSyncRunOptions } from '@/lib/api';

/** One sync run with its diagnostics: the one read both sync run dialogs share (#1174). */
export function useProviderSyncRunQuery(syncRunId: string) {
  return useQuery({ ...getProviderSyncRunOptions({ path: { syncRunId } }), retry: false });
}

import { useQuery } from '@tanstack/react-query';
import { getProviderSyncRun } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import type { ProviderSyncRunDetail } from './root-admin-sync-utils';

/** One sync run with its diagnostics: the one read both sync run dialogs share (#1174). */
export function useProviderSyncRunQuery(syncRunId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.providerSyncRun(syncRunId),
    queryFn: async (): Promise<ProviderSyncRunDetail> => {
      const response = await getProviderSyncRun({ path: { syncRunId } });
      if (!response.data) {
        throwApiError(response.error, 'Provider sync run response is missing data.');
      }
      return response.data;
    },
    retry: false,
  });
}

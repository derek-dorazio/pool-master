import { useQuery } from '@tanstack/react-query';
import { listSyncableProviderLeagues, type SyncableProviderLeagueDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * The provider leagues a sport league may sync from (#2064), as the API decides them: the
 * settings dialog lists exactly these.
 */
export function useSyncableProviderLeaguesQuery(sportLeagueId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.syncableProviderLeagues(sportLeagueId),
    queryFn: async (): Promise<SyncableProviderLeagueDto[]> => {
      const response = await listSyncableProviderLeagues({ path: { sportLeagueId } });
      if (!response.data?.providerLeagues) {
        throwApiError(response.error, 'The syncable provider leagues response is missing data.');
      }
      return response.data.providerLeagues;
    },
    retry: false,
  });
}

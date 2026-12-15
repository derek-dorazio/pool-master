import { useQuery } from '@tanstack/react-query';
import { listSyncableProviderLeaguesOptions, type ListSyncableProviderLeaguesResponse } from '@/lib/api';

/**
 * The provider leagues a sport league may sync from (#2064), as the API decides them: the
 * settings dialog lists exactly these.
 */
export function useSyncableProviderLeaguesQuery(sportLeagueId: string) {
  return useQuery({
    ...listSyncableProviderLeaguesOptions({ path: { sportLeagueId } }),
    select: (answer: ListSyncableProviderLeaguesResponse) => answer.providerLeagues,
    retry: false,
  });
}

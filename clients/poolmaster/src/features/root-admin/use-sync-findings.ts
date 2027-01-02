import { useQuery } from '@tanstack/react-query';
import {
  changeProviderSyncFindingStatus,
  countProviderSyncFindingsOptions,
  type ChangeProviderSyncFindingStatusRequest,
  type CountProviderSyncFindingsResponse,
  type ProviderSyncFindingDto,
} from '@/lib/api';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { findingChangeReads } from './sync-finding-writes';

/**
 * The Findings menu's count (#3308): how many findings need an action now, as the API counts them.
 * Read when Manage opens and each time a Findings page opens (the shell's navigation asks), after a
 * change to a finding, and when the admin comes back to the browser tab.
 */
export function useSyncFindingCountsQuery() {
  return useQuery({
    ...countProviderSyncFindingsOptions(),
    select: (answer: CountProviderSyncFindingsResponse) => answer.needsAction,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/**
 * Resolves, waives (with a note) or reopens a finding, from the status the screen shows (#3022):
 * a finding the sync moved since is refused with SYNC_FINDING_STATUS_CHANGED, not overwritten.
 */
export function useChangeSyncFindingStatus(seen: { id: string; status: ChangeProviderSyncFindingStatusRequest['seenStatus'] }, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (change: Omit<ChangeProviderSyncFindingStatusRequest, 'seenStatus'>): Promise<ProviderSyncFindingDto> => {
      const response = await changeProviderSyncFindingStatus({ path: { findingId: seen.id }, body: { ...change, seenStatus: seen.status } });
      return response.data.finding;
    },
    invalidates: findingChangeReads(),
    onSuccess: options.onSuccess,
  });
}

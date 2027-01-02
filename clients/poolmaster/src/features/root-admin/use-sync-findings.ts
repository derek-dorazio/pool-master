import { useQuery } from '@tanstack/react-query';
import {
  changeProviderSyncFindingStatus,
  countProviderSyncFindingsOptions,
  getProviderSyncFindingOptions,
  mapProviderSyncFindingParticipant,
  type ChangeProviderSyncFindingStatusRequest,
  type CountProviderSyncFindingsResponse,
  type GetProviderSyncFindingResponse,
  type ProviderSyncFindingDto,
} from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { findingChangeReads } from './sync-finding-writes';
import { participantReads } from './use-sport-catalog';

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

/** One sync finding, as the map participant page reads it. */
export function useSyncFindingQuery(findingId: string) {
  return useQuery({
    ...readWhenKnown(getProviderSyncFindingOptions, findingId === '' ? null : { path: { findingId } }),
    select: (answer: GetProviderSyncFindingResponse) => answer.finding,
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

/** Maps an unmapped participant finding's feed id to a participant, which resolves it. */
export function useMapSyncFindingParticipant(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (participantId: string): Promise<ProviderSyncFindingDto> => {
      const response = await mapProviderSyncFindingParticipant({ path: { findingId }, body: { participantId } });
      return response.data.finding;
    },
    invalidates: [...findingChangeReads(), ...participantReads()],
    onSuccess: options.onSuccess,
  });
}

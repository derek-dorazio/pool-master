import type { QueryKey } from '@tanstack/react-query';
import {
  countProviderSyncFindingsQueryKey,
  getProviderSyncFindingQueryKey,
  listProviderSyncFindingsQueryKey,
  listProviderSyncFindingSlotChoicesQueryKey,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * Every finding read: the list, the menu's count, each finding and its slot choices. Its own file,
 * so the start watch's writes can name it without a cycle through the finding hooks.
 */
export function syncFindingReads(): QueryKey[] {
  return [
    listProviderSyncFindingsQueryKey(),
    countProviderSyncFindingsQueryKey(),
    readsOf(getProviderSyncFindingQueryKey),
    readsOf(listProviderSyncFindingSlotChoicesQueryKey),
  ];
}


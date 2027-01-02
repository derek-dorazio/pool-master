import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  listProvidersOptions,
  listProvidersQueryKey,
  listSportLeagueSyncsQueryKey,
  listSyncableProviderLeaguesQueryKey,
  type ListProvidersResponse,
  type ProviderSettingRangesDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * The provider list, each sport league's syncable provider leagues and every league's Syncs rows
 * (which show the provider's name and its expected gaps): what a provider save makes stale.
 */
export function providerReads(): QueryKey[] {
  return [listProvidersQueryKey(), readsOf(listSyncableProviderLeaguesQueryKey), readsOf(listSportLeagueSyncsQueryKey)];
}

/** The data providers, the handful the sync pages and an event's score source choose from. */
export function useProvidersQuery({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    ...listProvidersOptions(),
    enabled,
    select: (answer: ListProvidersResponse) => answer.providers,
    retry: false,
  });
}

/** How many providers are up, from the same read as the provider list; undefined until it has loaded. */
export function useHealthyProviderCount(): number | undefined {
  const countQuery = useQuery({
    ...listProvidersOptions(),
    select: (answer: ListProvidersResponse) => answer.healthyProviderCount,
    retry: false,
  });
  return countQuery.data;
}

/**
 * The ranges the API holds each provider setting to, from the same read as the provider list;
 * undefined until it has loaded.
 */
export function useProviderSettingRanges(): ProviderSettingRangesDto | undefined {
  const rangesQuery = useQuery({
    ...listProvidersOptions(),
    select: (answer: ListProvidersResponse) => answer.settingRanges,
    retry: false,
  });
  return rangesQuery.data;
}

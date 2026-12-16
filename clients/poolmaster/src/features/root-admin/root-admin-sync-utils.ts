import type {
  ProviderSummaryDto,
  ProviderSyncRunDetailDto,
  ProviderSyncRunDto,
} from '@/lib/api';

// #205 — the canonical named components, not indexes into the response map.
export type ProviderSyncRun = ProviderSyncRunDto;
export type ProviderSyncRunDetail = ProviderSyncRunDetailDto;
export type ProviderSummary = ProviderSummaryDto;

/** A run's counts as labelled facts: `liveScoreUpdatesReturned` reads "Live Score Updates Returned". */
export function buildStatsSummary(run: Pick<ProviderSyncRun, 'stats'>) {
  return Object.entries(run.stats).map(([key, value]) => ({
    key,
    label: key
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, (char) => char.toUpperCase()),
    value,
  }));
}

export type ProviderSyncRunDetails = NonNullable<ProviderSyncRunDetail['details']>;

export function getDetailsSection<K extends 'providerPayload' | 'jobPayload'>(
  details: ProviderSyncRunDetails | null | undefined,
  key: K,
): NonNullable<ProviderSyncRunDetails[K]> | null {
  return details?.[key] ?? null;
}

export function formatJsonPayload(payload: unknown) {
  return JSON.stringify(payload, null, 2);
}

/**
 * A sport league's selected provider mapping row as the repository reads select it (#3366): the
 * mapping with its provider league and that league's provider joined, for unit tests that hand a
 * mocked Prisma client the rows a read returns.
 */
import { providerSourceIdOf, type ProviderLeagueWithProvider, type SportLeagueFeedMapping } from '@poolmaster/shared/domain';
import type { Prisma } from '@prisma/client';
import type { FEED_MAPPING_SELECT, SelectedMappingRow } from '../../packages/core-api/src/adapters/prisma-sync-provider';

type FeedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof FEED_MAPPING_SELECT }>;

export interface TestProviderLeague {
  /** The provider columns; a plan with no player stats unless a test says otherwise. */
  provider: Omit<SelectedMappingRow['providerLeague']['provider'], 'hasPlayerStats'> & { hasPlayerStats?: boolean };
  league: Omit<SelectedMappingRow['providerLeague'], 'provider'>;
}

export function selectedMappingRow({ provider, league }: TestProviderLeague, id = `mapping-${league.id}`): SelectedMappingRow {
  return { id, providerLeagueId: league.id, providerLeague: { ...league, provider: { hasPlayerStats: false, ...provider } } };
}

/**
 * A sport league's provider mapping as a read of its provider is handed it (#3383): the mapping
 * with the provider league and provider rows its read joined.
 */
export function feedMappingOf(providerLeague: ProviderLeagueWithProvider, id = `mapping-${providerLeague.league.id}`): SportLeagueFeedMapping {
  const { provider, league } = providerLeague;
  return {
    id,
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: provider.code,
    providerName: provider.name,
    providerRowId: provider.id,
    providerIsEnabled: provider.isEnabled,
    providerSyncStart: provider.syncStart,
    providerHasPlayerStats: provider.hasPlayerStats,
    providerId: providerSourceIdOf(provider.code),
    providerLeague,
  };
}

/** The row a repository read selects for `feedMappingOf(providerLeague, id)`: the mapping with its provider league and provider columns. */
export function feedMappingRow({ provider, league }: ProviderLeagueWithProvider, id = `mapping-${league.id}`): FeedMappingRow {
  const { connection, ...columns } = provider;
  const { sport, ...leagueColumns } = league;
  return {
    id,
    providerLeagueId: league.id,
    providerLeague: {
      ...leagueColumns,
      sport: { sport },
      provider: {
        ...columns,
        baseUrl: connection?.baseUrl ?? null,
        requestsPerMinute: connection?.requestsPerMinute ?? null,
        webhookPollMinutes: connection?.webhookPollMinutes ?? null,
        webhookRoundPollMinutes: connection?.webhookRoundPollMinutes ?? null,
      },
    },
  };
}

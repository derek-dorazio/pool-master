/**
 * A sport league's selected provider mapping row as the repository reads select it (#3366): the
 * mapping with its provider league and that league's provider joined, for unit tests that hand a
 * mocked Prisma client the rows a read returns.
 */
import { ProviderCode, ProviderSyncKind, syncProviderOf, type ProviderLeagueWithProvider, type SportLeagueFeedMapping, type SportLeagueSyncKindProvider, type SportLeagueSyncProvider } from '@poolmaster/shared/domain';
import type { SportLeaguePageMapping } from '@poolmaster/shared/db';
import type { Prisma } from '@prisma/client';
import { buildProviderMapping } from '../factories';
import type { FEED_MAPPING_SELECT, SelectedMappingRow } from '../../packages/core-api/src/adapters/prisma-sync-provider';

type FeedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof FEED_MAPPING_SELECT }>;

export interface TestProviderLeague {
  /** The provider columns; a plan with no player stats, and a vendor naming its own keys, unless a test says otherwise. */
  provider: Omit<SelectedMappingRow['providerLeague']['provider'], 'hasPlayerStats' | 'namesOurKeys'> & { hasPlayerStats?: boolean; namesOurKeys?: boolean };
  /** The provider league columns; one that lists its players unless a test says otherwise. */
  league: Omit<SelectedMappingRow['providerLeague'], 'provider' | 'listsPlayers'> & { listsPlayers?: boolean };
}

export function selectedMappingRow({ provider, league }: TestProviderLeague, id = `mapping-${league.id}`): SelectedMappingRow {
  return { id, providerLeagueId: league.id, providerLeague: { listsPlayers: true, ...league, provider: { hasPlayerStats: false, namesOurKeys: false, ...provider } } };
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
    providerLeagueListsPlayers: league.listsPlayers,
    providerLeagueStatCorrectionHours: league.statCorrectionHours,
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

/** Every sync kind of a league read from `mapping` (#3288), as a league synced by one provider holds them; none when `mapping` is null. */
export function syncedBy<Mapping>(mapping: Mapping | null): readonly SportLeagueSyncKindProvider<Mapping>[] {
  return mapping === null ? [] : Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, mapping }));
}

/** The rows a repository read of a league's `syncProviders` returns when every kind reads `mappingRow` (#3288); none when it is null. */
export function syncProviderRowsOf<Row>(mappingRow: Row | null): { syncKind: ProviderSyncKind; sportLeagueProviderMapping: Row }[] {
  return mappingRow === null ? [] : Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, sportLeagueProviderMapping: mappingRow }));
}

/** The mapping a test league reads its events from (#3288). */
export function eventsMappingOf<Mapping>(league: { syncProviders: readonly SportLeagueSyncKindProvider<Mapping>[] }): Mapping | null {
  return syncProviderOf(league, ProviderSyncKind.EVENTS);
}

/**
 * A sport league page's `syncProviders` when every kind reads one mapping of `provider` (#3288),
 * that mapping sent as `providerCode`; none when `provider` is null.
 */
export function pageSyncProviders(
  provider: SportLeagueSyncProvider | null,
  providerCode: ProviderCode = ProviderCode.BALLDONTLIE,
  syncProviderSwitch: SportLeaguePageMapping['syncProviderSwitch'] = { code: ProviderCode.BALLDONTLIE, isEnabled: true, webhooksEnabled: false },
): readonly SportLeagueSyncKindProvider<SportLeaguePageMapping>[] {
  return syncedBy(provider === null ? null : { ...buildProviderMapping({ providerCode, providerLeagueId: provider.providerLeagueId }), syncProvider: provider, syncProviderSwitch });
}

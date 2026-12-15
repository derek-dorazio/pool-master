/**
 * A sport league's selected provider mapping row as the repository reads select it (#3366): the
 * mapping with its provider league and that league's provider joined, for unit tests that hand a
 * mocked Prisma client the rows a read returns.
 */
import type { SelectedMappingRow } from '../../packages/core-api/src/adapters/prisma-sync-provider';

export interface TestProviderLeague {
  provider: SelectedMappingRow['providerLeague']['provider'];
  league: Omit<SelectedMappingRow['providerLeague'], 'provider'>;
}

export function selectedMappingRow({ provider, league }: TestProviderLeague, id = `mapping-${league.id}`): SelectedMappingRow {
  return { id, providerLeagueId: league.id, providerLeague: { ...league, provider } };
}

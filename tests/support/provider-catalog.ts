/**
 * The provider rows a test's sport league reads name their sync provider from (#2063), as the app
 * sets its store at startup: only the provider leagues the test lists.
 */
import { useProviderCatalog, type CatalogProviderLeague } from '../../packages/core-api/src/adapters/provider-catalog';

export function useTestProviderCatalog(...leagues: CatalogProviderLeague[]): void {
  const byId = new Map(leagues.map((each) => [each.league.id, each] as const));
  useProviderCatalog({ findLeague: (providerLeagueId) => byId.get(providerLeagueId) });
}

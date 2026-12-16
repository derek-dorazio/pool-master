/**
 * The providers as a sport league's event sync needs them (#1997, #3383): a provider league a
 * request names and the leagues that are switched on, each read with its provider when the request
 * asks, and whether this task has an adapter with a reader for a league (the registry, by Provider
 * code, #2073).
 */
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { SportDataProviderLookup } from '../sport-catalog/sport-league-service';
import type { ProviderRegistry } from './core/provider-registry';

export function providerLookupOf(
  repository: Pick<ProviderSettingsRepository, 'findLeagueById' | 'findEnabled'>,
  registry: Pick<ProviderRegistry, 'byCode'>,
): SportDataProviderLookup {
  return {
    enabledLeagues: async () => (await repository.findEnabled()).flatMap((provider) => provider.leagues.map((league) => ({ provider, league }))),
    findLeague: (providerLeagueId) => repository.findLeagueById(providerLeagueId),
    hasReaderFor: (providerCode, providerLeagueCode) => registry.byCode(providerCode)?.hasReaderFor(providerLeagueCode) ?? false,
  };
}

/** No provider at all: turning a sport league's sync on is refused. */
export const NO_PROVIDERS: SportDataProviderLookup = {
  enabledLeagues: () => Promise.resolve([]),
  findLeague: () => Promise.resolve(null),
  hasReaderFor: () => false,
};

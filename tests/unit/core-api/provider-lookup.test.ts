import { ProviderCode } from '@poolmaster/shared/domain';
import { NO_PROVIDERS, providerLookupOf } from '../../../packages/core-api/src/modules/ingestion/provider-lookup';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider, providerRowOf } from '../../support/balldontlie-provider-rows';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';

// What a sport league's event sync asks of the providers (#1997, #3383): a provider league with
// its provider and the leagues switched on, each read from the rows when asked, and whether this
// task's adapter has a reader for a league, from the registry.

const NO_ROWS = { findLeagueById: () => Promise.resolve(null), findEnabled: () => Promise.resolve([]) };

describe('providerLookupOf', () => {
  it('reads a provider league with its provider by the league\'s id each time it is asked, and answers null for an id no row has', async () => {
    const nfl = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'nfl');
    if (nfl === undefined) throw new Error('The test rows have no NFL league');
    const found = { provider: providerRowOf(balldontlieTestProvider()), league: nfl };
    const findLeagueById = jest.fn((id: string) => Promise.resolve(id === nfl.id ? found : null));
    const lookup = providerLookupOf({ ...NO_ROWS, findLeagueById }, registryWith(null));

    await expect(lookup.findLeague(nfl.id)).resolves.toBe(found);
    await expect(lookup.findLeague(nfl.id)).resolves.toBe(found);
    await expect(lookup.findLeague('00000000-0000-4000-8000-000000000000')).resolves.toBeNull();
    expect(findLeagueById).toHaveBeenCalledTimes(3);
  });

  it('lists each league of the providers read as switched on with its provider, reading them again on every ask', async () => {
    const findEnabled = jest.fn(() => Promise.resolve([balldontlieTestProvider()]));
    const lookup = providerLookupOf({ ...NO_ROWS, findEnabled }, registryWith(null));

    const all = await lookup.enabledLeagues();
    await lookup.enabledLeagues();

    expect(all.map(({ league }) => league.id)).toEqual(BALLDONTLIE_TEST_LEAGUES.map((league) => league.id));
    expect(new Set(all.map(({ provider }) => provider.code))).toEqual(new Set(['BALLDONTLIE']));
    expect(findEnabled).toHaveBeenCalledTimes(2);
  });

  it('says a league has a reader when the Provider\'s adapter is built here and reads that league, and not otherwise', () => {
    const built = fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE, hasReaderFor: (code) => code === 'nfl' });
    const lookup = providerLookupOf(NO_ROWS, registryWith(built));
    const nothingBuilt = providerLookupOf(NO_ROWS, registryWith(null));

    expect(lookup.hasReaderFor(ProviderCode.BALLDONTLIE, 'nfl')).toBe(true);
    expect(lookup.hasReaderFor(ProviderCode.BALLDONTLIE, 'lpga')).toBe(false);
    expect(nothingBuilt.hasReaderFor(ProviderCode.BALLDONTLIE, 'nfl')).toBe(false);
  });
});

describe('NO_PROVIDERS', () => {
  it('finds no provider league, no enabled league and no reader, so turning a league\'s sync on is refused', async () => {
    await expect(NO_PROVIDERS.enabledLeagues()).resolves.toEqual([]);
    await expect(NO_PROVIDERS.findLeague('any')).resolves.toBeNull();
    expect(NO_PROVIDERS.hasReaderFor(ProviderCode.BALLDONTLIE, 'nfl')).toBe(false);
  });
});

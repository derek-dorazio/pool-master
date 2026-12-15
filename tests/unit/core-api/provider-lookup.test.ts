import { ProviderCode } from '@poolmaster/shared/domain';
import { NO_PROVIDERS, providerLookupOf } from '../../../packages/core-api/src/modules/ingestion/provider-lookup';
import { ProviderSettingsStore } from '../../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { registerConfiguredProviders } from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { BALLDONTLIE_TEST_LEAGUES, balldontlieTestProvider, lookingOnce, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';

// What a sport league's event sync asks of the providers (#1997): a provider league with its
// provider from the rows, and the running provider from the registry.

describe('providerLookupOf', () => {
  it('finds a provider league with its provider from the rows, and nothing for an id no row has', async () => {
    const store = new ProviderSettingsStore({ findAll: () => Promise.resolve([balldontlieTestProvider()]) });
    await store.load();
    const lookup = providerLookupOf(store, registryWith(null));
    const nfl = BALLDONTLIE_TEST_LEAGUES.find((league) => league.code === 'nfl');

    expect(lookup.findLeague(nfl?.id ?? '')).toMatchObject({ provider: { code: 'BALLDONTLIE' }, league: { code: 'nfl' } });
    expect(lookup.findLeague('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('lists every provider league with its provider from the rows', async () => {
    const store = new ProviderSettingsStore({ findAll: () => Promise.resolve([balldontlieTestProvider()]) });
    await store.load();
    const all = providerLookupOf(store, registryWith(null)).allLeagues();

    expect(all.map(({ league }) => league.id)).toEqual(BALLDONTLIE_TEST_LEAGUES.map((league) => league.id));
    expect(new Set(all.map(({ provider }) => provider.code))).toEqual(new Set(['BALLDONTLIE']));
  });

  it('says a league is read when its Provider is running here and its adapter reads that league, and not otherwise', () => {
    const running = fakeSportDataProvider({ providerId: 'balldontlie', providerName: 'BALLDONTLIE', servesLeague: (code) => code === 'nfl' });
    const lookup = providerLookupOf({ all: () => [], findLeague: () => undefined, lookingAgain: lookingOnce }, registryWith(running));
    const nothingRunning = providerLookupOf({ all: () => [], findLeague: () => undefined, lookingAgain: lookingOnce }, registryWith(null));

    expect(lookup.readsLeague(ProviderCode.BALLDONTLIE, 'nfl')).toBe(true);
    expect(lookup.readsLeague(ProviderCode.BALLDONTLIE, 'lpga')).toBe(false);
    expect(nothingRunning.readsLeague(ProviderCode.BALLDONTLIE, 'nfl')).toBe(false);
  });
});

describe('NO_PROVIDERS', () => {
  it('finds no provider league and no running provider, so turning a league\'s sync on is refused', () => {
    expect(NO_PROVIDERS.allLeagues()).toEqual([]);
    expect(NO_PROVIDERS.findLeague('any')).toBeUndefined();
    expect(NO_PROVIDERS.readsLeague(ProviderCode.BALLDONTLIE, 'nfl')).toBe(false);
  });

  it('looks for a provider league a sync is turned on with once more over rows read again, through the store', async () => {
    const found = { provider: balldontlieTestProvider(), league: BALLDONTLIE_TEST_LEAGUES[0] };
    const looks: string[] = [];
    const lookup = providerLookupOf({ all: () => [], findLeague: (id) => (id === found.league.id ? found : undefined), lookingAgain: (look) => { looks.push('look'); return lookingOnce(look); } }, registryWith(null));

    await expect(lookup.findLeagueLookingAgain(found.league.id)).resolves.toBe(found);
    await expect(lookup.findLeagueLookingAgain('another')).resolves.toBeUndefined();
    expect(looks).toHaveLength(2);
  });
});

describe('a provider and its league made on another task (#3282)', () => {
  it('turning a sync on with that league finds it and its running provider on a task that had read neither: the rows are read again before the registry is asked', async () => {
    // Two tasks over the same rows, each with its own store and registry.
    const league = { ...BALLDONTLIE_TEST_LEAGUES[0], id: '00000000-0000-4000-8000-00000000aa01', providerId: poolmasterTestProvider().id, code: 'tour' };
    let rows = [balldontlieTestProvider()];
    const findAll = jest.fn(() => Promise.resolve(rows));
    const other = new ProviderSettingsStore({ findAll });
    await other.load();
    const registry = new ProviderRegistry();
    registerConfiguredProviders(registry, other, { findNewest: () => Promise.resolve(null) }, { POOLMASTER_ENVIRONMENT: 'development', BALLDONTLIE_API_KEY: 'a-key' });
    const lookup = providerLookupOf(other, registry);
    // The first task makes the provider and its league; this one has not read them.
    rows = [balldontlieTestProvider(), poolmasterTestProvider({ leagues: [league] })];
    findAll.mockClear();
    expect(lookup.findLeague(league.id)).toBeUndefined();

    const found = await lookup.findLeagueLookingAgain(league.id);

    expect(found).toMatchObject({ provider: { code: ProviderCode.POOLMASTER }, league: { code: 'tour' } });
    expect(lookup.readsLeague(ProviderCode.POOLMASTER, 'tour')).toBe(true);
    expect(findAll).toHaveBeenCalledTimes(1);
  });
});

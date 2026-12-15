import { ProviderCode } from '../../../packages/shared/domain';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import {
  buildProvidersFromRows,
  registerConfiguredProviders,
  type RefreshedProviderRows,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import type { ProviderSettings } from '../../../packages/shared/domain';
import { providerByCode } from '../../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { balldontlieTestProvider, lookingOnce, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';

/** A local run. `NODE_ENV` is what a bundler or Jest might set; it must not matter. */
const LOCAL = { POOLMASTER_ENVIRONMENT: 'development' } as const;

/** Rows that never change: no listener is ever told, and a missed provider reads nothing again. */
function rowsOf(providers: readonly ProviderSettings[]): RefreshedProviderRows {
  return {
    all: () => providers,
    byCode: (code) => providerByCode(providers, code),
    enabledLeagues: (code) => providerByCode(providers, code)?.leagues.filter((league) => league.isEnabled) ?? [],
    lookingAgain: lookingOnce,
    onRowsChanged: () => undefined,
    rereadAfterMissedProvider: () => undefined,
  };
}

/** Rows a test changes while the "task" runs: `change` holds new rows and tells the listener, as the store does after a read. */
function changingRows(initial: readonly ProviderSettings[]) {
  let held = initial;
  let listener: (() => void) | undefined;
  const reread = jest.fn();
  const rows: RefreshedProviderRows = {
    all: () => held,
    byCode: (code) => providerByCode(held, code),
    enabledLeagues: (code) => providerByCode(held, code)?.leagues.filter((league) => league.isEnabled) ?? [],
    lookingAgain: lookingOnce,
    onRowsChanged: (told) => {
      listener = told;
    },
    rereadAfterMissedProvider: reread,
  };
  return {
    rows,
    reread,
    change: (next: readonly ProviderSettings[]) => {
      held = next;
      listener?.();
    },
  };
}

const NO_ROWS = rowsOf([]);
/** No document is loaded: a provider whose reads return them is built but answers nothing. */
const NO_DOCUMENTS = { findNewest: () => Promise.resolve(null) };

describe('provider bindings', () => {
  it('pool-master-rop.5: rejects missing default providers in deployed runtimes', () => {
    const registry = new ProviderRegistry();
    const qaRegistry = new ProviderRegistry();

    expect(() =>
      registerConfiguredProviders(registry, NO_ROWS, NO_DOCUMENTS, {
        NODE_ENV: 'production',
        POOLMASTER_ENVIRONMENT: 'prod',
      }),
    ).toThrow('No sport data provider is configured for this runtime.');

    expect(() =>
      registerConfiguredProviders(qaRegistry, NO_ROWS, NO_DOCUMENTS, {
        NODE_ENV: 'production',
        POOLMASTER_ENVIRONMENT: 'qa',
      }),
    ).toThrow('No sport data provider is configured for this runtime.');
  });

  it('does not silently register hidden providers when the environment is unconfigured', () => {
    const registry = new ProviderRegistry();

    registerConfiguredProviders(registry, NO_ROWS, NO_DOCUMENTS, { ...LOCAL });

    expect(registry.all()).toEqual([]);
  });

  it('reads no provider from the retired SPORT_DATA_DEFAULT_PROVIDER and SPORT_DATA_PROVIDER_BINDINGS_JSON, so the old QA mock binding registers nothing', () => {
    const registry = new ProviderRegistry();

    registerConfiguredProviders(registry, NO_ROWS, NO_DOCUMENTS, {
      ...LOCAL,
      SPORT_DATA_DEFAULT_PROVIDER: 'mock-contest-feed',
      SPORT_DATA_PROVIDER_BINDINGS_JSON: JSON.stringify({
        providers: { 'mock-contest-feed': { baseUrl: 'http://mock-contest-feed-provider.qa.poolmaster.internal:3105' } },
      }),
    });

    expect(registry.all()).toEqual([]);
  });

  describe('the Provider rows', () => {
    it('registers an enabled BALLDONTLIE row by its Provider code, reading its enabled leagues, with the key from the environment', () => {
      const registry = new ProviderRegistry();

      registerConfiguredProviders(registry, rowsOf([balldontlieTestProvider()]), NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });

      const provider = registry.byCode(ProviderCode.BALLDONTLIE);
      expect(provider?.providerId).toBe('balldontlie');
      expect(provider?.servesLeague('pga')).toBe(true);
      expect(provider?.servesLeague('mlb')).toBe(true);
    });

    it('registers nothing for a row that is switched off', () => {
      const registry = new ProviderRegistry();

      registerConfiguredProviders(registry, rowsOf([balldontlieTestProvider({ isEnabled: false })]), NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });

      expect(registry.all()).toEqual([]);
    });

    it('skips an enabled row whose key is missing or blank and logs why, rather than calling the vendor unauthenticated', () => {
      const logger = fakeLogger();
      const missing = new ProviderRegistry();
      const blank = new ProviderRegistry();

      registerConfiguredProviders(missing, rowsOf([balldontlieTestProvider()]), NO_DOCUMENTS, LOCAL, logger);
      registerConfiguredProviders(blank, rowsOf([balldontlieTestProvider()]), NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: '  ' }, logger);

      expect(missing.all()).toEqual([]);
      expect(blank.all()).toEqual([]);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providers.apiKeyMissing', providerCode: 'BALLDONTLIE' }), expect.any(String));
    });

    it('fails a deployed startup when its only row is skipped for a missing key, as with nothing configured', () => {
      expect(() => registerConfiguredProviders(new ProviderRegistry(), rowsOf([balldontlieTestProvider()]), NO_DOCUMENTS, { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'qa' }))
        .toThrow('No sport data provider is configured for this runtime.');
    });

    it('builds an adapter for each enabled row', () => {
      const rows = rowsOf([balldontlieTestProvider()]);

      const providers = buildProvidersFromRows(rows, NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });

      expect(providers.map((provider) => provider.providerId)).toEqual(['balldontlie']);
    });

    it('hands each built adapter its Provider\'s rate-limit observer, so a rate-limiting Provider raises its finding', () => {
      const observer = { refused: jest.fn(), answered: jest.fn() };
      const rateLimits = jest.fn(() => observer);

      registerConfiguredProviders(new ProviderRegistry(), rowsOf([balldontlieTestProvider()]), NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' }, undefined, buildProvidersFromRows, rateLimits);

      expect(rateLimits).toHaveBeenCalledWith('BALLDONTLIE');
    });
  });

  describe('a provider whose reads return loaded documents (#3282)', () => {
    it('is built from its enabled row with no key and no connection, and serves the leagues its row has when asked, not when built', () => {
      const leagues = [{ ...balldontlieTestProvider().leagues[0], id: '00000000-0000-4000-8000-00000000aa01', code: 'tour' }];
      const rows = [poolmasterTestProvider()];
      const registry = new ProviderRegistry();

      registerConfiguredProviders(registry, rowsOf(rows), NO_DOCUMENTS, LOCAL);
      const provider = registry.byCode(ProviderCode.POOLMASTER);

      expect(provider?.providerId).toBe('poolmaster');
      expect(provider?.servesLeague('tour')).toBe(false);
      rows[0] = poolmasterTestProvider({ leagues });
      expect(provider?.servesLeague('tour')).toBe(true);
    });

    it('is not built while its row is switched off', () => {
      expect(buildProvidersFromRows(rowsOf([poolmasterTestProvider({ isEnabled: false })]), NO_DOCUMENTS, LOCAL)).toEqual([]);
    });

    it('never stands in for a licensed feed: a deployed startup still fails when the only called provider is skipped for a missing key', () => {
      expect(() => registerConfiguredProviders(new ProviderRegistry(), rowsOf([balldontlieTestProvider(), poolmasterTestProvider()]), NO_DOCUMENTS, { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'qa' }))
        .toThrow('No sport data provider is configured for this runtime.');
    });

    it('starts a deployed runtime whose only enabled provider is one that is never called', () => {
      const registry = new ProviderRegistry();

      registerConfiguredProviders(registry, rowsOf([balldontlieTestProvider({ isEnabled: false }), poolmasterTestProvider()]), NO_DOCUMENTS, { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'qa' });

      expect(registry.all().map((provider) => provider.providerCode)).toEqual([ProviderCode.POOLMASTER]);
    });
  });

  describe('no test data where it is not allowed (#3282)', () => {
    const testData = (overrides: Partial<ProviderSettings> = {}) => poolmasterTestProvider({ id: '00000000-0000-4000-8000-00000000dd01', code: ProviderCode.TEST_DATA, name: 'Test data', ...overrides });
    const startIn = (environment: string, rows: readonly ProviderSettings[]) =>
      () => registerConfiguredProviders(new ProviderRegistry(), rowsOf(rows), NO_DOCUMENTS, { POOLMASTER_ENVIRONMENT: environment, BALLDONTLIE_API_KEY: 'unit-test-key' });

    it.each(['staging', 'prod'])('refuses to start in %s while a test data provider row exists, switched on or off', (environment) => {
      expect(startIn(environment, [balldontlieTestProvider(), testData()])).toThrow('A test data provider row exists in an environment that allows no test data.');
      expect(startIn(environment, [balldontlieTestProvider(), testData({ isEnabled: false })])).toThrow('A test data provider row exists in an environment that allows no test data.');
    });

    it.each(['staging', 'prod'])('starts in %s with the provider of loaded documents and no test data row', (environment) => {
      expect(startIn(environment, [balldontlieTestProvider(), poolmasterTestProvider()])).not.toThrow();
    });

    it.each(['development', 'test', 'ci', 'qa'])('starts in %s with a test data provider row, and runs it', (environment) => {
      const registry = new ProviderRegistry();

      registerConfiguredProviders(registry, rowsOf([balldontlieTestProvider(), testData()]), NO_DOCUMENTS, { POOLMASTER_ENVIRONMENT: environment, BALLDONTLIE_API_KEY: 'unit-test-key' });

      expect(registry.all().map((provider) => provider.providerCode)).toContain(ProviderCode.TEST_DATA);
    });

    it('does not take a running task down when a test data row appears after the start', () => {
      const { rows, change } = changingRows([balldontlieTestProvider()]);
      registerConfiguredProviders(new ProviderRegistry(), rows, NO_DOCUMENTS, { POOLMASTER_ENVIRONMENT: 'staging', BALLDONTLIE_API_KEY: 'unit-test-key' });

      expect(() => change([balldontlieTestProvider(), testData()])).not.toThrow();
    });
  });

  describe('provider rows that change while the task runs (#3282)', () => {
    it('runs a provider whose row is made after the start, with no restart', () => {
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([balldontlieTestProvider()]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });
      expect(registry.byCode(ProviderCode.POOLMASTER)).toBeNull();

      change([balldontlieTestProvider(), poolmasterTestProvider()]);

      expect(registry.byCode(ProviderCode.POOLMASTER)?.providerId).toBe('poolmaster');
    });

    it('keeps the adapter a provider already has when the rows change around it, rather than building a second', () => {
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([balldontlieTestProvider()]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });
      const running = registry.byCode(ProviderCode.BALLDONTLIE);

      change([balldontlieTestProvider(), poolmasterTestProvider()]);

      expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBe(running);
    });

    it('stops answering a provider whose row is switched off, by its code and by its feed id, and leaves the others running', () => {
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([balldontlieTestProvider(), poolmasterTestProvider()]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });

      change([balldontlieTestProvider(), poolmasterTestProvider({ isEnabled: false })]);

      expect(registry.byCode(ProviderCode.POOLMASTER)).toBeNull();
      expect(registry.bySourceId('poolmaster')).toBeNull();
      expect(registry.all().map((provider) => provider.providerCode)).toEqual([ProviderCode.BALLDONTLIE]);
    });

    it('builds a provider afresh when its row is switched off and then on again', () => {
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([poolmasterTestProvider()]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, LOCAL);
      const first = registry.byCode(ProviderCode.POOLMASTER);

      change([poolmasterTestProvider({ isEnabled: false })]);
      change([poolmasterTestProvider()]);

      const second = registry.byCode(ProviderCode.POOLMASTER);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
    });

    it('logs a late provider that cannot be built with its code and keeps the task and its other providers running', () => {
      const logger = fakeLogger();
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([poolmasterTestProvider()]);
      const failingLate = jest.fn<ReturnType<typeof buildProvidersFromRows>, Parameters<typeof buildProvidersFromRows>>((givenRows, ...rest) => {
        if (givenRows.all().some((row) => row.code === ProviderCode.BALLDONTLIE)) throw new Error('no adapter for this row');
        return buildProvidersFromRows(givenRows, ...rest);
      });
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, LOCAL, logger, failingLate);

      expect(() => change([poolmasterTestProvider(), balldontlieTestProvider()])).not.toThrow();

      expect(registry.all().map((provider) => provider.providerCode)).toEqual([ProviderCode.POOLMASTER]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ingestion.providers.lateBuildFailed', providerCodes: [ProviderCode.BALLDONTLIE], error: 'no adapter for this row' }),
        expect.any(String),
      );
    });

    it('does not ask again for a late provider that failed to build until its row is switched off and on', () => {
      const registry = new ProviderRegistry();
      const { rows, change } = changingRows([poolmasterTestProvider()]);
      const factory = jest.fn<ReturnType<typeof buildProvidersFromRows>, Parameters<typeof buildProvidersFromRows>>((givenRows, ...rest) => {
        if (givenRows.all().some((row) => row.code === ProviderCode.BALLDONTLIE)) throw new Error('no adapter for this row');
        return buildProvidersFromRows(givenRows, ...rest);
      });
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, LOCAL, fakeLogger(), factory);
      change([poolmasterTestProvider(), balldontlieTestProvider()]);
      const callsAfterFailure = factory.mock.calls.length;

      change([poolmasterTestProvider(), balldontlieTestProvider()]);

      expect(factory.mock.calls.length).toBe(callsAfterFailure);
    });

    it('still stops the start when a row\'s adapter cannot be built as the task starts', () => {
      const { rows } = changingRows([poolmasterTestProvider()]);

      expect(() =>
        registerConfiguredProviders(new ProviderRegistry(), rows, NO_DOCUMENTS, LOCAL, undefined, () => {
          throw new Error('no adapter for this row');
        }),
      ).toThrow('no adapter for this row');
    });

    it('has the rows read again when a lookup names a provider no row is held for, and answers not running at once', () => {
      const registry = new ProviderRegistry();
      const { rows, reread } = changingRows([balldontlieTestProvider()]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' });

      expect(registry.byCode(ProviderCode.POOLMASTER)).toBeNull();
      expect(registry.bySourceId('poolmaster')).toBeNull();

      expect(reread.mock.calls).toEqual([[ProviderCode.POOLMASTER], [ProviderCode.POOLMASTER]]);
    });

    it('reads nothing again for a provider whose row is held but switched off or missing its key: there is nothing new to learn', () => {
      const registry = new ProviderRegistry();
      const { rows, reread } = changingRows([balldontlieTestProvider(), poolmasterTestProvider({ isEnabled: false })]);
      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, LOCAL);

      expect(registry.byCode(ProviderCode.POOLMASTER)).toBeNull();
      expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBeNull();

      expect(reread).not.toHaveBeenCalled();
    });
  });

  describe('the registry', () => {
    it('answers a feed id no Provider carries with null and tells no one of a miss', () => {
      const registry = new ProviderRegistry();
      const missed = jest.fn();
      registry.onMiss(missed);

      expect(registry.bySourceId('no-such-feed')).toBeNull();

      expect(missed).not.toHaveBeenCalled();
    });

    it('unregisters a code it does not hold without effect', () => {
      const registry = new ProviderRegistry();
      const running = fakeSportDataProvider({ providerId: 'feed-a' });
      registry.register(running);

      registry.unregister(ProviderCode.POOLMASTER);

      expect(registry.all()).toEqual([running]);
    });
  });

  describe('an injected provider factory', () => {
    it('registers each provider it builds by its own Provider code, none ahead of another', () => {
      const registry = new ProviderRegistry();
      const first = fakeSportDataProvider({ providerId: 'feed-a' });
      const second = fakeSportDataProvider({ providerId: 'feed-b', providerCode: 'OTHER_FEED' as ProviderCode });

      registerConfiguredProviders(registry, NO_ROWS, NO_DOCUMENTS, LOCAL, undefined, () => [first, second]);

      expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBe(first);
      expect(registry.byCode('OTHER_FEED' as ProviderCode)).toBe(second);
      expect(registry.all()).toEqual([first, second]);
    });

    it('is handed the Provider rows, the loaded documents and the environment, so a factory can add its fake beside the rows\' adapters', () => {
      const registry = new ProviderRegistry();
      const rows = rowsOf([balldontlieTestProvider()]);
      const env = { ...LOCAL, BALLDONTLIE_API_KEY: 'a-key' };
      const fake = fakeSportDataProvider({ providerId: 'feed-a', providerCode: 'OTHER_FEED' as ProviderCode });

      registerConfiguredProviders(registry, rows, NO_DOCUMENTS, env, undefined, (givenRows, givenDocuments, givenEnv, logger) => [fake, ...buildProvidersFromRows(givenRows, givenDocuments, givenEnv, logger)]);

      expect(registry.byCode('OTHER_FEED' as ProviderCode)).toBe(fake);
      expect(registry.byCode(ProviderCode.BALLDONTLIE)?.providerId).toBe('balldontlie');
    });

    it('fails a deployed startup when it builds no provider, as with nothing configured', () => {
      expect(() => registerConfiguredProviders(new ProviderRegistry(), NO_ROWS, NO_DOCUMENTS, { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'prod' }, undefined, () => []))
        .toThrow('No sport data provider is configured for this runtime.');
    });
  });
});

import { Credential } from '../../../packages/core-api/src/core/config';
import { ProviderCode, type ProviderSettings } from '../../../packages/shared/domain';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import {
  buildProviderAdapters,
  registerProviderAdapters,
  requireEnabledProvidersBuilt,
  requireNoTestDataProvider,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { balldontlieTestProvider, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';

/** A local run. `NODE_ENV` is what a bundler or Jest might set; it must not matter. */
const LOCAL = { POOLMASTER_ENVIRONMENT: 'development' } as const;
const DEPLOYED = { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'qa' } as const;
const KEY = new Credential('a-key');
/** No document is loaded: a provider whose reads return them is built but answers nothing. */
const NO_DOCUMENTS = { findNewest: () => Promise.resolve(null) };

const settings = (balldontlieApiKey: Credential | null) => ({ balldontlieApiKey, tuning: TEST_PROVIDER_CALL_TUNING });

/** A registry with the adapters a task given this BALLDONTLIE key builds. */
function registryBuiltFrom(balldontlieApiKey: Credential | null): ProviderRegistry {
  const registry = new ProviderRegistry();
  registerProviderAdapters(registry, NO_DOCUMENTS, settings(balldontlieApiKey));
  return registry;
}

describe('provider adapters, built as the task starts (#3383)', () => {
  it('builds one adapter for every Provider code from the code and the task\'s secrets, with no Provider row read', () => {
    const registry = registryBuiltFrom(KEY);

    expect(registry.builtCodes()).toEqual(new Set(Object.values(ProviderCode)));
    expect(registry.byCode(ProviderCode.BALLDONTLIE)?.providerCode).toBe(ProviderCode.BALLDONTLIE);
    expect(registry.byCode(ProviderCode.POOLMASTER)?.providerCode).toBe(ProviderCode.POOLMASTER);
  });

  it('gives the BALLDONTLIE adapter a reader for each league it knows how to read, whichever leagues its rows switch on', () => {
    const provider = registryBuiltFrom(KEY).byCode(ProviderCode.BALLDONTLIE);

    expect(provider?.hasReaderFor('pga')).toBe(true);
    expect(provider?.hasReaderFor('mlb')).toBe(true);
    expect(provider?.hasReaderFor('no-such-league')).toBe(false);
  });

  it('builds no adapter for a called provider whose key is not set and logs why, rather than calling the vendor unauthenticated', () => {
    const logger = fakeLogger();
    const missing = new ProviderRegistry();

    registerProviderAdapters(missing, NO_DOCUMENTS, settings(null), logger);

    expect(missing.byCode(ProviderCode.BALLDONTLIE)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providers.apiKeyMissing', providerCode: 'BALLDONTLIE' }), expect.any(String));
  });

  it('builds a provider whose reads return loaded documents with no key and no connection', () => {
    const registry = registryBuiltFrom(null);

    expect(registry.builtCodes()).toEqual(new Set([ProviderCode.POOLMASTER, ProviderCode.TEST_DATA]));
  });

  it('hands each called adapter its Provider\'s rate-limit observer, so a rate-limiting Provider raises its finding', () => {
    const observer = { refused: jest.fn(), answered: jest.fn() };
    const rateLimits = jest.fn(() => observer);

    registerProviderAdapters(new ProviderRegistry(), NO_DOCUMENTS, settings(KEY), undefined, buildProviderAdapters, rateLimits);

    expect(rateLimits).toHaveBeenCalledWith('BALLDONTLIE');
  });

  it('stops the start when an adapter cannot be built', () => {
    expect(() =>
      registerProviderAdapters(new ProviderRegistry(), NO_DOCUMENTS, settings(null), undefined, () => {
        throw new Error('no adapter for this code');
      }),
    ).toThrow('no adapter for this code');
  });

  describe('no test data where it is not allowed (#3282)', () => {
    const testData = (overrides: Partial<ProviderSettings> = {}) => poolmasterTestProvider({ id: '00000000-0000-4000-8000-00000000dd01', code: ProviderCode.TEST_DATA, name: 'Test data', ...overrides });
    const startIn = (environment: string, row: ProviderSettings | null) => () => requireNoTestDataProvider(row, { POOLMASTER_ENVIRONMENT: environment });

    it.each(['staging', 'prod'])('refuses to start in %s while a test data provider row exists, switched on or off', (environment) => {
      expect(startIn(environment, testData())).toThrow('A test data provider row exists in an environment that allows no test data.');
      expect(startIn(environment, testData({ isEnabled: false }))).toThrow('A test data provider row exists in an environment that allows no test data.');
    });

    it.each(['staging', 'prod'])('starts in %s with no test data provider row', (environment) => {
      expect(startIn(environment, null)).not.toThrow();
    });

    it.each(['development', 'test', 'ci', 'qa'])('starts in %s with a test data provider row', (environment) => {
      expect(startIn(environment, testData())).not.toThrow();
    });
  });

  describe('an injected provider factory', () => {
    it('registers each provider it builds by its own Provider code, none ahead of another', () => {
      const registry = new ProviderRegistry();
      const first = fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE });
      const second = fakeSportDataProvider({ providerCode: 'OTHER_FEED' as ProviderCode });

      registerProviderAdapters(registry, NO_DOCUMENTS, settings(null), undefined, () => [first, second]);

      expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBe(first);
      expect(registry.byCode('OTHER_FEED' as ProviderCode)).toBe(second);
    });

    it('is handed the loaded documents and the settings, so a factory can add its fake beside the built adapters', () => {
      const registry = new ProviderRegistry();
      const fake = fakeSportDataProvider({ providerCode: 'OTHER_FEED' as ProviderCode });

      registerProviderAdapters(registry, NO_DOCUMENTS, settings(KEY), undefined, (documents, handed, logger) => [fake, ...buildProviderAdapters(documents, handed, logger)]);

      expect(registry.byCode('OTHER_FEED' as ProviderCode)).toBe(fake);
      expect(registry.byCode(ProviderCode.BALLDONTLIE)?.providerCode).toBe(ProviderCode.BALLDONTLIE);
    });
  });
});

describe('the start check on the enabled Provider rows (#3383)', () => {
  it('lets a deployed task start when every enabled called provider has its adapter built', () => {
    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(KEY), [balldontlieTestProvider(), poolmasterTestProvider()], DEPLOYED); }).not.toThrow();
  });

  it('refuses a deployed start when no Provider row is switched on', () => {
    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(KEY), [], DEPLOYED); })
      .toThrow('No sport data provider is configured for this runtime.');
    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(KEY), [], { NODE_ENV: 'production', POOLMASTER_ENVIRONMENT: 'prod' }); })
      .toThrow('No sport data provider is configured for this runtime.');
  });

  it('refuses a deployed start when an enabled called provider was not built for a missing key, naming its code in the log', () => {
    const logger = fakeLogger();

    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(null), [balldontlieTestProvider()], DEPLOYED, logger); })
      .toThrow('No sport data provider is configured for this runtime.');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providers.unconfigured', providerCodes: [ProviderCode.BALLDONTLIE] }), expect.any(String));
  });

  it('never lets a provider of loaded documents stand in for a licensed feed: a deployed start still refuses when the enabled called provider was not built', () => {
    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(null), [balldontlieTestProvider(), poolmasterTestProvider()], DEPLOYED); })
      .toThrow('No sport data provider is configured for this runtime.');
  });

  it('starts a deployed task whose only enabled provider is one that is never called, the called one being switched off', () => {
    // findEnabled reads only rows that are switched on, so BALLDONTLIE's row is not among them.
    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(null), [poolmasterTestProvider()], DEPLOYED); }).not.toThrow();
  });

  it('only logs, outside a deployed environment, that ingestion stays off', () => {
    const logger = fakeLogger();

    expect(() => { requireEnabledProvidersBuilt(registryBuiltFrom(null), [balldontlieTestProvider()], LOCAL, logger); }).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providers.unconfigured', providerCodes: [ProviderCode.BALLDONTLIE] }), expect.any(String));
  });
});

/**
 * The sport data provider adapters this task has (#1997, #3383). One adapter is built per Provider
 * code as the task starts, from the code and this task's secrets alone; its API key comes from
 * Secrets Manager through the task definition. No adapter holds a Provider or ProviderLeague row:
 * each call is handed the rows it works for, read with the work. A sport league syncs from the
 * provider its selected mapping names (#2073), so no provider serves a sport ahead of another.
 * Whether a provider is switched on is its row's `isEnabled`, never the environment (#2039).
 */
import { systemClock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { isConnectedProvider, ProviderCode, type ProviderRow, type ProviderSettings } from '@poolmaster/shared/domain';
import type { ProviderDocumentRepository } from '@poolmaster/shared/db';
import type { SportDataProvider } from './provider-interface';
import type { ProviderRegistry } from './provider-registry';
import { BalldontlieAdapter, StoredDocumentProvider } from '../adapters';
import { allowsTestData, isDeployedEnvironment, readAppEnv, type Credential } from '../../../core/config';
import type { ProviderCallTuning, ProviderRateLimitObserver } from './provider-call-policy';

/** What this task's adapters are built from besides their code: its secrets, and how their calls are paced and retried. */
export interface ProviderAdapterSettings {
  /** BALLDONTLIE's API key, from the system config; null where none is set, and it then does not run. */
  readonly balldontlieApiKey: Credential | null;
  /** The system config's part for a provider's calls (`providerCallTuning`). */
  readonly tuning: ProviderCallTuning;
}

/**
 * Builds the adapters a task has, one per Provider code at most. The app takes it as a dependency,
 * so a functional or integration test registers its own fake provider from test code.
 */
export type SportDataProviderFactory = (documents: ProviderDocuments, settings: ProviderAdapterSettings, logger?: FastifyBaseLogger, rateLimits?: ProviderRateLimitObservers) => SportDataProvider[];

/** The loaded provider documents, as a provider whose reads return them reads them (#3282). */
export type ProviderDocuments = Pick<ProviderDocumentRepository, 'findNewest'>;

/** Each Provider's observer of how its calls end, for its rate-limit finding (league model 1c). */
export type ProviderRateLimitObservers = (code: ProviderCode) => ProviderRateLimitObserver;

type AdapterFactory = (code: ProviderCode, documents: ProviderDocuments, settings: ProviderAdapterSettings, logger?: FastifyBaseLogger, rateLimits?: ProviderRateLimitObservers) => SportDataProvider | null;

/** A provider whose reads return loaded documents (#3282): it needs no secret and calls nothing. */
const storedDocuments: AdapterFactory = (code, documents) => new StoredDocumentProvider({
  providerCode: code,
  documents,
});

/**
 * Each Provider code's adapter, built from the code and this task's secrets alone: no factory is
 * handed a row. One whose secret is not set here is not built, and says so.
 */
const adapterFactories: Readonly<Record<ProviderCode, AdapterFactory>> = {
  [ProviderCode.BALLDONTLIE]: (code, _documents, { balldontlieApiKey, tuning }, logger, rateLimits) => {
    if (balldontlieApiKey === null) {
      logger?.warn(
        { action: 'ingestion.providers.apiKeyMissing', providerCode: code },
        'BALLDONTLIE_API_KEY is not set, so BALLDONTLIE does not run here',
      );
      return null;
    }
    return new BalldontlieAdapter({
      apiKey: balldontlieApiKey,
      tuning,
      now: systemClock,
      ...(rateLimits && { rateLimits: rateLimits(code) }),
      ...(logger && { logger }),
    });
  },
  [ProviderCode.POOLMASTER]: storedDocuments,
  [ProviderCode.TEST_DATA]: storedDocuments,
};

/** Every Provider code's adapter; a code whose secret is not set is left out. */
export const buildProviderAdapters: SportDataProviderFactory = (documents, settings, logger, rateLimits) => Object.values(ProviderCode)
  .flatMap((code) => adapterFactories[code](code, documents, settings, logger, rateLimits) ?? []);

/**
 * Builds and registers each Provider code's adapter, once, as the task starts (#3383): the only
 * place an adapter is built. Which codes there are comes from the factories above, never from
 * which rows exist or are switched on, so a provider row made or switched on while the task runs
 * needs nothing built: its adapter is here already, and the work that reads the row finds it.
 */
export function registerProviderAdapters(
  registry: ProviderRegistry,
  documents: ProviderDocuments,
  settings: ProviderAdapterSettings,
  logger?: FastifyBaseLogger,
  buildProviders: SportDataProviderFactory = buildProviderAdapters,
  rateLimits?: ProviderRateLimitObservers,
): void {
  // Every adapter is built before any is registered.
  for (const provider of buildProviders(documents, settings, logger, rateLimits)) {
    registry.register(provider);
    logger?.info(
      { action: 'ingestion.providers.registered', providerCode: provider.providerCode },
      'Registered a sport data provider\'s adapter.',
    );
  }
}

/**
 * No test data where it is not allowed (#3282): a task refuses to start in an environment that
 * allows none while a test data provider row exists, switched on or off. The row's one writer
 * (`createTestDataProvider`) refuses there, so a row can only have arrived another way, such as a
 * restore from another environment, and the task says so instead of serving it. Checked as the
 * task starts only: a row that appears later never takes a running task down, and loads for it are
 * refused (403 `TEST_DATA_NOT_ALLOWED`). It reads the provider row alone: test slots, events and
 * participants are not looked at.
 */
export function requireNoTestDataProvider(testDataProvider: ProviderRow | null, env: NodeJS.ProcessEnv = process.env, logger?: FastifyBaseLogger): void {
  if (testDataProvider === null) return;
  const environment = readAppEnv(env);
  if (allowsTestData(environment)) return;
  const message = 'A test data provider row exists in an environment that allows no test data.';
  logger?.error({ action: 'ingestion.providers.testDataNotAllowed', environment }, message);
  throw new Error(message);
}

/**
 * The start check, on the enabled Provider rows as the task read them while starting (#3383): a
 * provider whose reads return loaded documents always builds (#3282), so it never stands in for a
 * missing licensed feed. An enabled provider the API calls whose adapter was not built here (its
 * secret is not set), or no enabled provider with an adapter at all, stops a deployed task from
 * starting; anywhere else it is logged and ingestion stays off.
 */
export function requireEnabledProvidersBuilt(
  registry: Pick<ProviderRegistry, 'builtCodes'>,
  enabled: readonly ProviderSettings[],
  env: NodeJS.ProcessEnv = process.env,
  logger?: FastifyBaseLogger,
): void {
  const built = registry.builtCodes();
  const notBuilt = enabled.filter((row) => isConnectedProvider(row) && !built.has(row.code)).map((row) => row.code);
  if (notBuilt.length === 0 && enabled.some((row) => built.has(row.code))) return;
  const message = 'No sport data provider is configured for this runtime.';
  if (isDeployedEnvironment(readAppEnv(env))) {
    logger?.error({ action: 'ingestion.providers.unconfigured', environment: readAppEnv(env), providerCodes: notBuilt }, message);
    throw new Error(message);
  }
  logger?.error(
    { action: 'ingestion.providers.unconfigured', providerCodes: notBuilt },
    'No sport data provider is configured. Ingestion will remain disabled until a provider is enabled with its key set.',
  );
}

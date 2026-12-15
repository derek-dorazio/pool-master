/**
 * The sport data providers this task runs (#1997). Each enabled Provider row builds its adapter,
 * with its base URL and rate read from the row on every request and its enabled leagues read at
 * startup; its API key comes from Secrets Manager through the task definition. A sport league
 * syncs from the provider its selected mapping names (#2073), so no provider serves a sport ahead
 * of another. Nothing about which providers run is read from the environment (#2039).
 */
import { systemClock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { isConnectedProvider, isTestDataProvider, ProviderCode, providerSourceIdOf, type ProviderLeagueSettings, type ProviderSettings } from '@poolmaster/shared/domain';
import type { ProviderDocumentRepository } from '@poolmaster/shared/db';
import type { SportDataProvider } from './provider-interface';
import type { ProviderRegistry } from './provider-registry';
import { BalldontlieAdapter, StoredDocumentProvider } from '../adapters';
import { allowsTestData, isDeployedEnvironment, readAppEnv } from '../../../core/config';
import { readBackgroundJobMaxTasks } from '../../background-jobs/background-job-runner';
import { errorMessage } from '../../../core/error-message';
import type { ProviderRateLimitObserver } from './provider-call-policy';

/** The Provider rows as the adapters read them: a row by code, and its enabled leagues. */
export interface ProviderRows {
  all(): readonly ProviderSettings[];
  byCode(code: ProviderCode): ProviderSettings | undefined;
  enabledLeagues(code: ProviderCode): ProviderLeagueSettings[];
  /** A look among the rows that is made once more over rows read again when it misses (`ProviderSettingsStore.lookingAgain`). */
  lookingAgain<Found>(look: () => Found | undefined): Promise<Found | undefined>;
}

/** The rows as the task's wiring follows them: told when they change, and able to read them again after a miss. */
export interface RefreshedProviderRows extends ProviderRows {
  onRowsChanged(listener: () => void): void;
  rereadAfterMissedProvider(code: ProviderCode): void;
}

/**
 * Builds the providers a task runs from the Provider rows. The app takes it as a
 * dependency, so a functional or integration test registers its own fake provider from test code.
 */
export type SportDataProviderFactory = (rows: ProviderRows, documents: ProviderDocuments, env: NodeJS.ProcessEnv, logger?: FastifyBaseLogger, rateLimits?: ProviderRateLimitObservers) => SportDataProvider[];

/** The loaded provider documents, as a provider whose reads return them reads them (#3282). */
export type ProviderDocuments = Pick<ProviderDocumentRepository, 'findNewest'>;

/** Each Provider's observer of how its calls end, for its rate-limit finding (league model 1c). */
export type ProviderRateLimitObservers = (code: ProviderCode) => ProviderRateLimitObserver;

type RowFactory = (row: ProviderSettings, rows: ProviderRows, documents: ProviderDocuments, env: NodeJS.ProcessEnv, logger?: FastifyBaseLogger, rateLimits?: ProviderRateLimitObservers) => SportDataProvider | null;

/** A provider whose reads return loaded documents (#3282): it needs no secret and calls nothing, with a connection or without. */
const storedDocuments: RowFactory = (row, rows, documents) => new StoredDocumentProvider({
  providerCode: row.code,
  providerId: providerSourceIdOf(row.code),
  providerName: row.name,
  // The rows as last read: a provider league made while the task runs is served without a restart.
  leagues: () => rows.enabledLeagues(row.code),
  lookingAgain: (look) => rows.lookingAgain(look),
  documents,
});

/** Each Provider code's adapter. One whose secret is not set here is not built, and says so. */
const rowFactories: Readonly<Record<ProviderCode, RowFactory>> = {
  [ProviderCode.BALLDONTLIE]: (row, rows, _documents, env, logger, rateLimits) => {
    // Checked as the task starts, with the provider's code, never at the first request.
    if (!isConnectedProvider(row)) throw new Error(`Provider ${row.code} is called over the network but its row has no connection.`);
    const apiKey = env['BALLDONTLIE_API_KEY']?.trim();
    if (!apiKey) {
      logger?.error(
        { action: 'ingestion.providers.apiKeyMissing', providerCode: row.code },
        'BALLDONTLIE is enabled but BALLDONTLIE_API_KEY is not set, so it does not run here',
      );
      return null;
    }
    return new BalldontlieAdapter({
      // The row as last read, so a Providers page edit reaches the next request.
      connection: () => {
        const current = rows.byCode(row.code);
        const { baseUrl, requestsPerMinute } = current !== undefined && isConnectedProvider(current) ? current.connection : row.connection;
        return { baseUrl, requestsPerMinute };
      },
      apiKey,
      leagues: rows.enabledLeagues(row.code),
      maxTasks: readBackgroundJobMaxTasks(env),
      now: systemClock,
      ...(rateLimits && { rateLimits: rateLimits(row.code) }),
      ...(logger && { logger }),
    });
  },
  [ProviderCode.POOLMASTER]: storedDocuments,
  [ProviderCode.TEST_DATA]: storedDocuments,
};

/** The enabled Provider rows' adapters; a row whose secret is not set is left out. */
export const buildProvidersFromRows: SportDataProviderFactory = (rows, documents, env, logger, rateLimits) => rows.all()
  .filter((row) => row.isEnabled)
  .flatMap((row) => rowFactories[row.code](row, rows, documents, env, logger, rateLimits) ?? []);

function requireDefaultProviderConfigured(
  env: NodeJS.ProcessEnv,
  logger?: FastifyBaseLogger,
): void {
  if (!isDeployedEnvironment(readAppEnv(env))) {
    return;
  }

  const message = 'No sport data provider is configured for this runtime.';
  logger?.error(
    {
      action: 'ingestion.providers.unconfigured',
      environment: readAppEnv(env),
    },
    message,
  );
  throw new Error(message);
}

/**
 * No test data where it is not allowed (#3282): a task refuses to start in an environment that
 * allows none while a test data provider row exists, switched on or off. The row's one writer
 * (`createTestDataProvider`) refuses there, so a row can only have arrived another way, such as a
 * restore from another environment, and the task says so instead of serving it. Checked as the
 * task starts only: a row that appears later never takes a running task down, and loads for it are
 * refused (403 `TEST_DATA_NOT_ALLOWED`). It reads the provider rows alone: test slots, events and
 * participants are not looked at.
 */
function requireNoTestDataProvider(rows: readonly ProviderSettings[], env: NodeJS.ProcessEnv, logger?: FastifyBaseLogger): void {
  if (!rows.some(isTestDataProvider)) return;
  const environment = readAppEnv(env);
  if (allowsTestData(environment)) return;
  const message = 'A test data provider row exists in an environment that allows no test data.';
  logger?.error({ action: 'ingestion.providers.testDataNotAllowed', environment }, message);
  throw new Error(message);
}

/**
 * Keeps the registry holding exactly the adapters of the enabled Provider rows (#3282), and is the
 * only place an adapter is built: once as the task starts, then each time the rows held change (a
 * minute's read, a re-read after a miss, a save this task took). So a provider row made or switched
 * on while the task runs is served without a restart, and one switched off stops being answered.
 *
 * As the task starts a row whose adapter cannot be built stops the start, as it always has. Later a
 * failure is logged with the providers' codes and leaves them unregistered: it never takes a
 * running task down. A row whose adapter was not built (its secret is not set here) is not tried
 * again until it is switched off and on.
 *
 * A lookup that finds no adapter for a provider with no row held has the rows read again, without
 * being waited for: a provider another task just made is running here by the next lookup.
 */
export function registerConfiguredProviders(
  registry: ProviderRegistry,
  rows: RefreshedProviderRows,
  documents: ProviderDocuments,
  env: NodeJS.ProcessEnv = process.env,
  logger?: FastifyBaseLogger,
  buildProviders: SportDataProviderFactory = buildProvidersFromRows,
  rateLimits?: ProviderRateLimitObservers,
): void {
  requireNoTestDataProvider(rows.all(), env, logger);
  /** The enabled rows an adapter was asked for, built or not. */
  const tried = new Set<ProviderCode>();

  /** Builds and registers the adapters of enabled rows not tried yet; answers those built. */
  const registerUntried = (untried: readonly ProviderSettings[]): SportDataProvider[] => {
    // The factory sees only the rows still to build; every other read is of the rows as held.
    const toBuild: ProviderRows = {
      all: () => untried,
      byCode: (code) => rows.byCode(code),
      enabledLeagues: (code) => rows.enabledLeagues(code),
      lookingAgain: (look) => rows.lookingAgain(look),
    };
    // Every provider is built before any is registered.
    const built = buildProviders(toBuild, documents, env, logger, rateLimits).filter((provider) => !tried.has(provider.providerCode));
    for (const row of untried) tried.add(row.code);
    for (const provider of built) {
      tried.add(provider.providerCode);
      registry.register(provider);
      logger?.info(
        { action: 'ingestion.providers.registered', providerId: provider.providerId, providerCode: provider.providerCode },
        'Registered configured sport data provider.',
      );
    }
    return built;
  };

  const enabledRows = () => rows.all().filter((row) => row.isEnabled);

  // As the task starts: each is registered by its Provider code; a league reaches it through its selected mapping (#2073).
  const providers = registerUntried(enabledRows());

  // A provider whose reads return loaded documents always builds (#3282), so it never stands in
  // for a missing licensed feed: an enabled provider the API calls must have built too.
  const built = new Set(providers.map((provider) => provider.providerCode));
  const called = rows.all().filter((row) => row.isEnabled && isConnectedProvider(row));
  if (providers.length === 0 || (called.length > 0 && !called.some((row) => built.has(row.code)))) {
    requireDefaultProviderConfigured(env, logger);
    logger?.error(
      { action: 'ingestion.providers.unconfigured' },
      'No sport data provider is configured. Ingestion will remain disabled until a provider is enabled with its key set.',
    );
  }

  rows.onRowsChanged(() => {
    const enabled = enabledRows();
    const enabledCodes = new Set(enabled.map((row) => row.code));
    // A row switched off, or gone, is answered no more; switched on again it is built afresh.
    for (const code of [...tried].filter((each) => !enabledCodes.has(each))) {
      tried.delete(code);
      registry.unregister(code);
      logger?.info({ action: 'ingestion.providers.unregistered', providerCode: code }, 'A provider is switched off, so it no longer runs here.');
    }
    const untried = enabled.filter((row) => !tried.has(row.code));
    if (untried.length === 0) return;
    try {
      registerUntried(untried);
    } catch (error) {
      for (const row of untried) tried.add(row.code);
      logger?.error(
        { action: 'ingestion.providers.lateBuildFailed', providerCodes: untried.map((row) => row.code), error: errorMessage(error) },
        'A provider switched on while the task runs could not be built, so it does not run here',
      );
    }
  });

  registry.onMiss((code) => {
    // A provider with a row held and no adapter has nothing new to read: it is off, or its secret is not set here.
    if (rows.byCode(code) === undefined) rows.rereadAfterMissedProvider(code);
  });
}

/**
 * The sport data providers this task runs (#1997). Each enabled Provider row builds its adapter,
 * with its base URL and rate read from the row on every request and its enabled leagues read at
 * startup; its API key comes from Secrets Manager through the task definition. A sport league
 * syncs from the provider its selected mapping names (#2073), so no provider serves a sport ahead
 * of another. Nothing about which providers run is read from the environment (#2039).
 */
import { systemClock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { isConnectedProvider, ProviderCode, providerSourceIdOf, type ProviderLeagueSettings, type ProviderSettings } from '@poolmaster/shared/domain';
import type { ProviderDocumentRepository } from '@poolmaster/shared/db';
import type { SportDataProvider } from './provider-interface';
import type { ProviderRegistry } from './provider-registry';
import { BalldontlieAdapter, StoredDocumentProvider } from '../adapters';
import { isDeployedEnvironment, readAppEnv } from '../../../core/config';
import { readBackgroundJobMaxTasks } from '../../background-jobs/background-job-runner';
import type { ProviderRateLimitObserver } from './provider-call-policy';

/** The Provider rows as the adapters read them: a row by code, and its enabled leagues. */
export interface ProviderRows {
  all(): readonly ProviderSettings[];
  byCode(code: ProviderCode): ProviderSettings | undefined;
  enabledLeagues(code: ProviderCode): ProviderLeagueSettings[];
  /** A look among the rows that is made once more over rows read again when it misses (`ProviderSettingsStore.lookingAgain`). */
  lookingAgain<Found>(look: () => Found | undefined): Promise<Found | undefined>;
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
  // Its reads return loaded documents (#3282): it needs no secret and calls nothing, with a connection or without.
  [ProviderCode.POOLMASTER]: (row, rows, documents) => new StoredDocumentProvider({
    providerCode: row.code,
    providerId: providerSourceIdOf(row.code),
    providerName: row.name,
    // The rows as last read: a provider league made while the task runs is served without a restart.
    leagues: () => rows.enabledLeagues(row.code),
    lookingAgain: (look) => rows.lookingAgain(look),
    documents,
  }),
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

export function registerConfiguredProviders(
  registry: ProviderRegistry,
  rows: ProviderRows,
  documents: ProviderDocuments,
  env: NodeJS.ProcessEnv = process.env,
  logger?: FastifyBaseLogger,
  buildProviders: SportDataProviderFactory = buildProvidersFromRows,
  rateLimits?: ProviderRateLimitObservers,
): void {
  // Every provider is built before any is registered.
  const providers = buildProviders(rows, documents, env, logger, rateLimits);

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

  // Each is registered by its Provider code; a league reaches it through its selected mapping (#2073).
  for (const provider of providers) {
    registry.register(provider);
    logger?.info(
      { action: 'ingestion.providers.registered', providerId: provider.providerId, providerCode: provider.providerCode },
      'Registered configured sport data provider.',
    );
  }
}

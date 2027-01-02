// PoolMaster API entry point for the active backend-first product surface.

import Fastify from 'fastify';
import { PrismaClient } from '@prisma/client';

// The app's assembly comes first: its imports register the shared schema components in the order the OpenAPI spec lists them.
import { composeApp } from './composition/app';

import { unitOfWorkClient } from './core/unit-of-work';
import { FASTIFY_AJV_OPTIONS } from './plugins/string-transforms';
import { FASTIFY_SCHEMA_CONTROLLER } from './plugins/serializer-cache';
import { createFastifyLoggerOptions } from './core/logger';
import { readListenPort, readSystemConfig, type SystemConfig } from './core/config';
import { closeConnectionsOnceIdle, stopOnSignal } from './core/shutdown';
import { JobStarts } from './core/job-start';
import { taskRolePlan } from './core/task-role';
import { PostgresJobLock } from './core/job-lock';
import { createCdnInvalidator } from './core/cdn-invalidator';
import { cdnInvalidatorTuning } from './composition/cdn-tuning';
import { systemClock } from './core/clock';
import { LeagueMembershipCache } from './core/league-membership-cache';
import { countingQueries } from './core/request-query-usage';
import { separateRelationLoads } from './core/relation-load-strategy';

import { signInRateLimitTuning } from './composition/request-limit-tuning';
import { SignInRateLimit } from './modules/auth/sign-in-rate-limit';
import { ProviderCode } from '@poolmaster/shared/domain';
import { buildOwners } from './composition/owners';
import { backgroundJobRunnerTuning } from './composition/background-job-runner-tuning';
import { providerCallTuning } from './composition/feed-tuning';
import { unitOfWorkLimits } from './composition/unit-of-work-limits';

import { ProviderRegistry } from './modules/ingestion/core';
import { submittedSyncRunIdsOf } from './modules/ingestion/event-sync-job-requests';
import { registerProviderAdapters, requireEnabledProvidersBuilt, requireNoTestDataProvider, type SportDataProviderFactory } from './modules/ingestion/core/provider-wiring';
import { SnsMessageVerifier } from './modules/email';
import { fetchSnsCertificate, visitSubscribeUrl } from './modules/email/sns-requests';
import { BackgroundJobRunner } from './modules/background-jobs';

/**
 * Milliseconds since the process started at each step of booting, logged once the server
 * listens (#2555), so a slow start on a small task shows which step took the time.
 */
const bootPhasesMs: { modulesLoaded: number; routesCompiled?: number; settingsLoaded?: number; appBuilt?: number; listening?: number } = { modulesLoaded: Math.round(performance.now()) };

export interface BuildAppOptions {
  /** Builds the sport data providers from the Provider rows; a test passes its own fake (#2039). */
  readonly buildSportDataProviders?: SportDataProviderFactory;
  /** The system config, where the caller has read it; read from the environment otherwise. */
  readonly config?: SystemConfig;
}

export function buildApp(options: BuildAppOptions = {}) {
  // The one read of the tuning values, credentials and deployment settings (#4468); a bad one stops the start here.
  const config = options.config ?? readSystemConfig(process.env);
  const { credentials, deployment, tuning: { retry, timeout } } = config;
  const app = Fastify({
    logger: createFastifyLoggerOptions('core-api', deployment),
    trustProxy: deployment.trustProxy,
    ajv: FASTIFY_AJV_OPTIONS,
    schemaController: FASTIFY_SCHEMA_CONTROLLER,
  });
  // Counts each request's queries against its budget (#1244), and loads each relation with its own
  // statement unless a read asks for one joined statement (#2544).
  // Each write route and job runs in one unit of work, and a write outside one throws (#3005).
  const prisma = unitOfWorkClient(countingQueries(separateRelationLoads(new PrismaClient({ datasourceUrl: credentials.databaseUrl.reveal() }))), unitOfWorkLimits(config.tuning).request);
  // This task's league membership reads, kept for a short TTL (#1355): every membership adapter reads through it.
  const leagueMembershipCache = new LeagueMembershipCache(config.tuning.cache.liveMs, systemClock);
  // Every repository, reader and transaction adapter, built once (#3004) by the one owner of its kind of data (#3975): the owner's named readers and writers, and nothing of its adapters.
  const owners = buildOwners(prisma, { leagueMembershipCache, tuning: config.tuning });
  const isOpenApiExport = process.env.OPENAPI_EXPORT === 'true';
  // Whether this task serves requests, runs the background work, or both (#1186).
  const role = taskRolePlan(deployment.role);

  const registry = new ProviderRegistry();
  const jobLock = new PostgresJobLock(credentials.databaseUrl, app.log);
  // The one job start scope (#3152): only the entry points open it, and the job queue reads it.
  const jobStarts = new JobStarts();
  // Every service, job handler, scheduler and route, assembled in one place the tests share (#3004).
  const {
    appSettings, authService, providerWebhooks, providerRateLimits, syncFindings, jobUnitOfWork,
    backgroundJobs, jobHandlers, providerSyncRunLedger, emailSender, sportLeagueSyncs, schedulers,
  } = composeApp(app, owners, {
    prisma,
    now: systemClock,
    config,
    jobStarts,
    role,
    providerRegistry: registry,
    // One sign-in and sign-up limit for every route that signs in or creates an account (#2404).
    signInRateLimit: new SignInRateLimit({ now: systemClock, logger: app.log, ...signInRateLimitTuning(config.tuning) }),
    jobLock,
    // Admin saves, and provider syncs that load an event's field, clear the public reads CloudFront keeps (#1181).
    cdn: createCdnInvalidator(deployment.cloudFrontDistributionId, app.log, systemClock, cdnInvalidatorTuning(config.tuning)),
    emailEvents: {
      // A message whose certificate could not be fetched is refused, and SNS delivers it again.
      verifier: new SnsMessageVerifier({ now: systemClock, maxAgeMs: config.tuning.email.noticeMaxAgeMs, failedFetchKeptMs: config.tuning.email.failedCertificateKeptMs, fetchCertificate: (url) => fetchSnsCertificate(url, { retryWaitsMs: retry.failFastMs, timeoutMs: timeout.outboundCallMs }) }),
      topicArn: deployment.sesEventsTopicArn,
      // SNS confirms a subscription a few times only, and with none confirmed no delivery report ever arrives.
      confirmSubscription: (url) => visitSubscribeUrl(url, { retryWaitsMs: retry.tryHardMs, timeoutMs: timeout.outboundCallMs }),
    },
    leagueMembershipCache,
  });
  // The task that runs the background work runs the job runner (#1186); a job it queues itself wakes
  // it, and one an API-only task queued is found by its poll.
  const backgroundJobRunner = new BackgroundJobRunner({ now: systemClock,
    starts: jobStarts,
    // The delivery port (#4552): handed to the job runner and to nothing else.
    jobs: owners.jobQueue.jobDelivery,
    backgroundJobTypeDefinitions: owners.jobQueue.backgroundJobTypeDefinitions,
    unitOfWork: jobUnitOfWork,
    // A job given up after its leases kept lapsing fails the sync runs it left in progress (#1828).
    abandonedRuns: { failRunsOfJob: (job) => providerSyncRunLedger.failAbandonedRunsOfJob(job.id, submittedSyncRunIdsOf(job)) },
    handlers: jobHandlers,
    tuning: backgroundJobRunnerTuning(config.tuning),
    logger: app.log,
  });
  // Each Provider code's adapter is built here, once, from the code and this task's secrets (#3383): no row is read for it.
  registerProviderAdapters(registry, owners.ingestion.providerDocuments, { balldontlieApiKey: credentials.balldontlieApiKey, tuning: providerCallTuning(config.tuning) }, app.log, options.buildSportDataProviders, (code) => providerRateLimits.observerFor(code));
  if (role.runsBackgroundWork) backgroundJobs.wakes(backgroundJobRunner);
  const {
    syncTick, eventLifecycleScheduler, squaresAutoDrawScheduler, sweepstakesAutoDrawScheduler,
    sportEventAutoReleaseScheduler, championshipYearSettleScheduler, dueNotificationsSchedulers, nightlyCleanupScheduler,
  } = schedulers;

  // =========================================================================
  // Lifecycle hooks
  // =========================================================================
  app.addHook('onReady', async () => {
    if (isOpenApiExport) {
      return;
    }
    bootPhasesMs.routesCompiled = Math.round(performance.now());
    const { environment, appBaseUrl, mail } = deployment;
    app.log.info(
      { action: 'systemConfig.inForce', tuning: config.tuning, deployment: { environment, role: deployment.role, appBaseUrl, mailProvider: mail.provider } },
      'The system tuning values and deployment settings in force',
    );

    // Settings load before the server reports ready, so nothing serves the code defaults in
    // place of a stored value; the background refresh then carries other tasks' saves here.
    await appSettings.load();
    appSettings.start();
    bootPhasesMs.settingsLoaded = Math.round(performance.now());
    // No task starts where a test data provider row exists and the environment allows no test data (#3282).
    requireNoTestDataProvider(await owners.ingestion.providerSettings.findRowByCode(ProviderCode.TEST_DATA), deployment.environment, app.log);
    // A deployed task does not start while an enabled provider the API calls has no adapter here.
    requireEnabledProvidersBuilt(registry, await owners.ingestion.providerSettings.findEnabled(), deployment.environment, app.log);
    // No task starts on a platform with no root admin unless it is given the first one to make (#3293).
    await jobUnitOfWork.run(() => authService.makeFirstRootAdmin(credentials.firstRootAdmin));
    await providerWebhooks.warnFlagsWithoutSecret(app.log);

    // An API-only task (#1186) serves requests and leaves everything below to the worker.
    if (!role.runsBackgroundWork) {
      app.log.info({ action: 'taskRole.apiOnly' }, 'Serving requests only; the worker runs the background work');
      return;
    }

    // A Provider's webhooks switched on with no signing secret here is an ERROR finding on each
    // league it syncs (#1999); setting the secret resolves it on the next start.
    // Not essential to starting: a failure is logged, and the schedulers below still start.
    try {
      const syncedLeagues = await sportLeagueSyncs.findEventSynced();
      await jobUnitOfWork.run(() => syncFindings.checkWebhookSecrets({
        syncedLeagues,
        isMissingSecret: (provider) => providerWebhooks.isFlagWithoutSecret(provider),
      }));
    } catch (err) {
      app.log.error({ action: 'ingestion.syncFinding.webhookCheckFailed', err }, 'Checking provider webhook secrets for sync findings failed');
    }

    // Ingestion
    if (process.env.AUTO_START_SCHEDULER !== 'false') {
      syncTick.start();
    }

    // Admin-managed event lifecycle (plans/124 §3.6) — always runs; it is
    // platform-wide and not gated by AUTO_START_SCHEDULER, which controls
    // only provider-sync loops.
    eventLifecycleScheduler.start();
    app.log.info('Event lifecycle scheduler started');

    // The automatic squares draw always runs, like the lifecycle sweep: it follows game times, not a provider.
    squaresAutoDrawScheduler.start();
    sweepstakesAutoDrawScheduler.start();

    // The automatic event release always runs, like the lifecycle sweep: each league's window turns it on or off.
    sportEventAutoReleaseScheduler.start();
    championshipYearSettleScheduler.start();

    // The clock-driven emails always run, each on its own timer, as the lifecycle sweep does.
    for (const scheduler of dueNotificationsSchedulers) scheduler.start();

    // The email outbox's sender always runs: every email waits in the outbox for it.
    emailSender.start();

    // Retention always runs, like the lifecycle sweep: nothing about it depends on a provider.
    nightlyCleanupScheduler.start();

    // The job runner always runs: every queued job waits for it.
    backgroundJobRunner.start();
  });

  // The background work stops first, while the server still answers the requests it has, so the two
  // waits share the time a stopping task has (#4685).
  let backgroundWorkStopped: Promise<unknown> = Promise.resolve();
  app.addHook('preClose', (done) => {
    appSettings.stop();
    syncTick.stop();
    eventLifecycleScheduler.stop();
    squaresAutoDrawScheduler.stop();
    sweepstakesAutoDrawScheduler.stop();
    sportEventAutoReleaseScheduler.stop();
    championshipYearSettleScheduler.stop();
    for (const scheduler of dueNotificationsSchedulers) scheduler.stop();
    nightlyCleanupScheduler.stop();
    // Both stop claiming and let what is in flight finish; a lapsed claim re-runs the rest.
    backgroundWorkStopped = Promise.all([backgroundJobRunner.stop(), emailSender.stop()]);
    done();
  });
  closeConnectionsOnceIdle(app);

  app.addHook('onClose', async () => {
    await backgroundWorkStopped;
    // The rate-limit findings already queued are written before the database connection closes.
    await providerRateLimits.settled();
    // Closing the lock connection releases this task's job locks for another task to take.
    await jobLock.close();
    await prisma.$disconnect();
  });

  return app;
}

async function start(): Promise<void> {
  const config = readSystemConfig(process.env);
  const app = buildApp({ config });
  stopOnSignal(app, config.tuning.timeout.stopMs, process);
  bootPhasesMs.appBuilt = Math.round(performance.now());
  const port = readListenPort(process.env);

  try {
    await app.listen({ port, host: '0.0.0.0' });
    bootPhasesMs.listening = Math.round(performance.now());
    app.log.info({ action: 'boot.phases', phasesMs: bootPhasesMs }, 'Booted: milliseconds since the process started at each step');
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (
  process.env.OPENAPI_EXPORT !== 'true'
  && process.env.POOLMASTER_DISABLE_AUTO_START !== 'true'
) {
  void start();
}

/**
 * The clock-driven sweeps a season cannot wait an hour for (test code), run while the season
 * server is stopped. The app's own task takes each sweep's job lock on its first run and keeps it
 * (a Postgres session lock), so another instance can only run one when no app task is up, as
 * happens between deploys. The suite stops the server, runs the sweep here with the same class and
 * so the same lock, and starts the server again; the jobs the sweep queued wait on the job table
 * for the app's runner. Only the championship year check is given a time: the one clock it moves.
 */
import { PrismaClient } from '@prisma/client';
import { currentJobStart, runWithJobStart, SYSTEM_START } from '../../packages/core-api/src/core/job-start';
import { endOfAnswer } from '../support/job-answers';
import { PostgresJobLock } from '../../packages/core-api/src/core/job-lock';
import { BackgroundJobQueue } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { PrismaBackgroundJobRepository } from '../../packages/core-api/src/adapters/prisma-background-job-repository';
import { PrismaSportEventRepository } from '../../packages/core-api/src/adapters/prisma-sport-catalog-repositories';
import { PrismaChampionshipYearRepository } from '../../packages/core-api/src/adapters/prisma-championship-year-repository';
import { PrismaProviderSyncFindingRepository } from '../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';
import { PrismaParticipantRepository } from '../../packages/core-api/src/adapters/prisma-participant-repository';
import { PrismaParticipantProviderMappingRepository } from '../../packages/core-api/src/adapters/prisma-participant-provider-mapping-repository';
import { PrismaSlotNamePatternRepository } from '../../packages/core-api/src/adapters/prisma-slot-name-pattern-repository';
import { PrismaProviderSettingsRepository } from '../../packages/core-api/src/adapters/prisma-provider-settings-repository';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { CurrentSeasonRecompute } from '../../packages/core-api/src/modules/sport-catalog/current-season-recompute';
import { SportEventAutoReleaseScheduler } from '../../packages/core-api/src/modules/events/sport-event-auto-release-scheduler';
import { ChampionshipYearSettleScheduler } from '../../packages/core-api/src/modules/championship/year-settle-service';
import { ChampionshipYearCheck } from '../../packages/core-api/src/modules/championship/year-check-service';
import { CheckChampionshipYearJobPayloadSchema } from '../../packages/core-api/src/modules/championship/year-check-job-requests';
import { ProviderSyncFindingService } from '../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { ParticipantService } from '../../packages/core-api/src/modules/participants/service';
import { ProviderSettingsStore } from '../../packages/core-api/src/modules/ingestion/provider-settings-store';
import { setProviderCatalog } from '../../packages/core-api/src/adapters/provider-catalog';
import { testDomainEvents } from '../support/domain-events';
import { fakeLogger } from '../support/fake-logger';
import { SEASON_DATABASE_URL } from './harness';
import { runnableSweep } from '../support/runnable-sweep';
import { passThroughUnitOfWork } from '../support/unit-of-work';

/** Throws unless the sweep ran here and finished: LockedSweep logs a skip or a failure and returns. */
function requireRan(logger: ReturnType<typeof fakeLogger>, label: string): void {
  const calls = [...logger.debug.mock.calls, ...logger.error.mock.calls];
  const problem = calls.find(([entry]) => typeof entry === 'object' && entry !== null
    && ['lockedSweep.heldElsewhere', 'lockedSweep.failed'].includes(String((entry as { action?: unknown }).action)));
  if (problem !== undefined) throw new Error(`The ${label} did not run: ${JSON.stringify(problem)}`);
}

async function withSweepWiring<T>(work: (wiring: { prisma: PrismaClient; jobLock: PostgresJobLock; jobs: BackgroundJobQueue }) => Promise<T>): Promise<T> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  const jobLock = new PostgresJobLock(SEASON_DATABASE_URL);
  try {
    // The provider rows the reads name a sync provider from, as the app loads them at startup.
    const providerRows = new ProviderSettingsStore(new PrismaProviderSettingsRepository(prisma));
    await providerRows.load();
    setProviderCatalog(providerRows);
    const jobs = new BackgroundJobQueue({ now: () => new Date(), jobs: new PrismaBackgroundJobRepository(prisma), currentStart: currentJobStart, providerIdOf: (code) => providerRows.byCode(code)?.id });
    return await work({ prisma, jobLock, jobs });
  } finally {
    await jobLock.close();
    await prisma.$disconnect();
  }
}

/** The automatic release sweep, once, now: queues a RELEASE_SPORT_EVENT job per event due. */
export async function runAutoReleaseSweep(): Promise<void> {
  await withSweepWiring(async ({ prisma, jobLock, jobs }) => {
    const logger = fakeLogger();
    await runnableSweep((sweeps) => new SportEventAutoReleaseScheduler({ sweeps, now: () => new Date(), unitOfWork: passThroughUnitOfWork, sportEvents: new PrismaSportEventRepository(prisma), jobs, jobLock, logger })).runSweep();
    requireRan(logger, 'automatic release sweep');
  });
}

/**
 * The championship year check, once, as if run at `at`, and the check job of each year it queued,
 * run here at `at` too (#2922): the app's runner would check the year at the real time, before its
 * settle date. What it did shows through the API: the year-end jobs it queued for the app's runner.
 * The queued check jobs stay for the app's runner, which finds their years not yet due and leaves
 * no row.
 */
export async function runChampionshipYearCheck(at: Date): Promise<void> {
  await withSweepWiring(async ({ prisma, jobLock, jobs }) => {
    const providerRows = await new PrismaProviderSettingsRepository(prisma).findAll();
    const findings = new ProviderSyncFindingService({
      repository: new PrismaProviderSyncFindingRepository(prisma),
      domainEvents: testDomainEvents({ queue: jobs }),
      providers: { all: () => providerRows },
      participants: new ParticipantService(new PrismaParticipantRepository(prisma), new PrismaParticipantProviderMappingRepository(prisma), testDomainEvents({ queue: jobs }), () => new Date()),
      slotNamePatterns: new PrismaSlotNamePatternRepository(prisma),
      jobs,
      now: () => at,
    });
    const logger = fakeLogger();
    const years = new PrismaChampionshipYearRepository(prisma);
    await runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ sweeps, unitOfWork: passThroughUnitOfWork, years, jobs, jobLock, logger, now: () => at })).runSweep();
    requireRan(logger, 'championship year check');
    const check = new ChampionshipYearCheck({ years, jobs, findings, logger, now: () => at });
    const queued = await prisma.backgroundJob.findMany({ where: { type: 'CHECK_CHAMPIONSHIP_YEAR', status: 'QUEUED' }, select: { payload: true } });
    for (const { payload } of queued) {
      // As the app's runner runs every job's handler: under the system's start, and the year ends its
      // answer carries are queued as the runner queues them (#3152), so they are system-started.
      await runWithJobStart(SYSTEM_START, async () => endOfAnswer(await check.checkJobYear(CheckChampionshipYearJobPayloadSchema.parse(payload)), (requests) => jobs.enqueueAll(requests)));
    }
  });
}

/**
 * The nightly current-Season recompute, once, now: each league's current Season chosen again from
 * its Season rows. The events sync reads a league's team list only for its current Season, so a run
 * whose Season was just added and moved around now needs it before that Season's seats can be set.
 */
export async function runCurrentSeasonRecompute(): Promise<void> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    await new CurrentSeasonRecompute(new PrismaSportLeagueSeasonRepository(prisma)).purge(new Date());
  } finally {
    await prisma.$disconnect();
  }
}

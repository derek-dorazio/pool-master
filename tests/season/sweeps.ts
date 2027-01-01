/**
 * The clock-driven sweeps a season cannot wait an hour for (test code), run while the season
 * server is stopped. The app's own task takes each sweep's job lock on its first run and keeps it
 * (a Postgres session lock), so another instance can only run one when no app task is up, as
 * happens between deploys. The suite stops the server, runs the sweep here with the same class and
 * so the same lock, and starts the server again; the jobs the sweep queued wait on the job table
 * for the app's runner. Only the championship year check is given a time: the one clock it moves.
 */
import { Credential } from '../../packages/core-api/src/core/config';
import { JobSchedule, JobStartedAs } from '@poolmaster/shared/domain';
import { PrismaClient } from '@prisma/client';
import { endOfAnswer } from '../support/job-answers';
import { PostgresJobLock } from '../../packages/core-api/src/core/job-lock';
import type { BackgroundJobQueue } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { CurrentSeasonRecompute } from '../../packages/core-api/src/modules/sport-catalog/current-season-recompute';
import { SportEventAutoReleaseScheduler } from '../../packages/core-api/src/modules/events/sport-event-auto-release-scheduler';
import { ChampionshipYearSettleScheduler } from '../../packages/core-api/src/modules/championship/year-settle-service';
import { ChampionshipYearCheck } from '../../packages/core-api/src/modules/championship/year-check-service';
import { CheckChampionshipYearJobPayloadSchema } from '../../packages/core-api/src/modules/championship/year-check-job-requests';
import { buildAdminOverrideOffers, buildBackgroundJobQueue, buildParticipantService, buildProviderSyncFindingService } from '../../packages/core-api/src/composition/services';
import { adaptersOver, appClientOver, seedUnit } from '../support/adapters-over';
import { PrismaUnitOfWork } from '../../packages/core-api/src/adapters/prisma-unit-of-work';
import { unitOfWork } from '../../packages/core-api/src/core/unit-of-work';
import { testDomainEvents } from '../support/domain-events';
import { fakeLogger } from '../support/fake-logger';
import { SEASON_DATABASE_URL } from './harness';
import { runnableSweep } from '../support/runnable-sweep';
import { testJobStarts } from '../support/in-memory-background-jobs';
import { providerRowsReading } from '../support/provider-rows-reading';
import { JOB_UNIT_OF_WORK } from '../support/system-config';
import { TEST_TUNING } from '../support/system-config';
import { scheduleDoorOf } from '../support/job-schedule-doors';

/** Throws unless the sweep ran here and finished: LockedSweep logs a skip or a failure and returns. */
function requireRan(logger: ReturnType<typeof fakeLogger>, label: string): void {
  const calls = [...logger.debug.mock.calls, ...logger.error.mock.calls];
  const problem = calls.find(([entry]) => typeof entry === 'object' && entry !== null
    && ['lockedSweep.heldElsewhere', 'lockedSweep.failed'].includes(String((entry as { action?: unknown }).action)));
  if (problem !== undefined) throw new Error(`The ${label} did not run: ${JSON.stringify(problem)}`);
}

async function withSweepWiring<T>(work: (wiring: { prisma: PrismaClient; jobLock: PostgresJobLock; jobs: BackgroundJobQueue<typeof JobStartedAs.FOLLOW_UP> }) => Promise<T>): Promise<T> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  const jobLock = new PostgresJobLock(new Credential(SEASON_DATABASE_URL));
  try {
    const adapters = adaptersOver(prisma);
    const jobs = buildBackgroundJobQueue(adapters, { startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), currentStart: () => testJobStarts.current() });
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
    await runnableSweep((sweeps) => new SportEventAutoReleaseScheduler({ intervalMs: TEST_TUNING.checkEvery.housekeepingMs, sweeps, now: () => new Date(), unitOfWork: new PrismaUnitOfWork(appClientOver(prisma), JOB_UNIT_OF_WORK), sportEvents: adaptersOver(prisma).sportEvents, jobs: scheduleDoorOf(jobs, JobSchedule.SPORT_EVENT_AUTO_RELEASE), jobLock, logger })).runSweep();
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
    const adapters = adaptersOver(prisma);
    const providerRows = await adapters.providerSettings.findAll();
    const findings = buildProviderSyncFindingService(adapters, {
      offers: buildAdminOverrideOffers(adapters, () => at),
      domainEvents: testDomainEvents({ queue: jobs }),
      providers: providerRowsReading(providerRows),
      participants: buildParticipantService(adapters, { domainEvents: testDomainEvents({ queue: jobs }), now: () => new Date() }),
      jobs,
      ownRequestJobs: jobs.as(JobStartedAs.OWN_REQUEST),
      now: () => at,
    });
    const logger = fakeLogger();
    const { championshipYears: years, settleSeasons, contestYears } = adapters;
    await runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ intervalMs: TEST_TUNING.checkEvery.housekeepingMs, sweeps, unitOfWork: new PrismaUnitOfWork(appClientOver(prisma), JOB_UNIT_OF_WORK), years, settleSeasons, jobs: scheduleDoorOf(jobs, JobSchedule.CHAMPIONSHIP_YEAR_CHECK), jobLock, logger, now: () => at })).runSweep();
    requireRan(logger, 'championship year check');
    const check = new ChampionshipYearCheck({ years, settleSeasons, contestYears, jobs, findings, logger, now: () => at });
    const queued = await prisma.backgroundJob.findMany({ where: { type: 'CHECK_CHAMPIONSHIP_YEAR', status: 'QUEUED' }, select: { payload: true } });
    for (const { payload } of queued) {
      // As the app's runner runs every job's handler: under the system's start, and the year ends its
      // answer carries are queued as the runner queues them (#3152), so they are system-started.
      await testJobStarts.runJobHandler(() => unitOfWork(appClientOver(prisma), async () => endOfAnswer(await check.checkJobYear(CheckChampionshipYearJobPayloadSchema.parse(payload)), (requests) => jobs.enqueueAll(requests)), JOB_UNIT_OF_WORK));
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
    await seedUnit(prisma, () => new CurrentSeasonRecompute(adaptersOver(prisma).sportLeagueSeasons).purge(new Date()));
  } finally {
    await prisma.$disconnect();
  }
}

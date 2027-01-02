/**
 * The lock and connection limits of a unit of work (#3071): a unit waits at most its
 * `lockTimeoutMs` for a row lock another connection holds, set as its first statement and for its
 * own transaction alone. A route whose lock read or connection wait runs out answers 503
 * `BUSY_TRY_AGAIN` with `Retry-After`; a job's attempt fails and is tried again. Each test holds a
 * real lock on a second connection.
 */
import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { JobStartedAs, BackgroundJobStatus, EmailSuppressionReason } from '@poolmaster/shared/domain';
import { buildTestFastify } from '../../support/test-fastify';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { logUnitOfWorkFailuresTo, unitOfWork, unitOfWorkClient, type UnitOfWorkLimits } from '../../../packages/core-api/src/core/unit-of-work';
import { unitOfWorkRoutes } from '../../../packages/core-api/src/plugins/unit-of-work';
import { releaseSportEventJob } from '../../../packages/core-api/src/modules/events/release-sport-event-job';
import { SyncLeagueEventsOf, syncLeagueEventsJob } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { asTestLaidJob, jobHandlers, testCurrentJobStart, testJobStarts } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { lockedSweeps } from '../../../packages/core-api/src/core/locked-sweep';
import { rowLocksOver } from '../../support/lock-code';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK, TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';
import { uniqueJobLockKey } from '../../support/job-locks';

/** These apps register no auth guard, so no request has a signed-in actor whose row the unit would hold. */
const noSignedInActor = { holdActor: (): Promise<boolean> => Promise.reject(new Error('A request in this test had a signed-in actor')) };

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const DOMAIN = '@lock-limits.integration.test';
/** A short lock wait, passed through the limits as the app passes its own. */
const SHORT_LOCK_MS = 300;
const SHORT_ROUTE: UnitOfWorkLimits = { ...ROUTE_UNIT_OF_WORK, lockTimeoutMs: SHORT_LOCK_MS };
let refusing: AppDatabase;

beforeAll(() => {
  refusing = unitOfWorkClient(getPrisma(), ROUTE_UNIT_OF_WORK);
});

afterEach(async () => {
  await getPrisma().emailSuppression.deleteMany({ where: { email: { endsWith: DOMAIN } } });
});

function addressOf(label: string): string {
  return `${label}-${randomUUID()}${DOMAIN}`;
}

async function suppressed(email: string): Promise<boolean> {
  return (await getPrisma().emailSuppression.findUnique({ where: { email } })) !== null;
}

/**
 * Holds `lockSql` (a `FOR UPDATE` read) on a connection of its own until the returned release is
 * called, as a job holding the row's lock to its commit would.
 */
async function holdingLock(holder: PrismaClient, lockSql: string, ...values: unknown[]): Promise<() => Promise<void>> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let locked: () => void = () => undefined;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  const held = holder.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(lockSql, ...values);
    locked();
    await released;
  }, { timeout: 20_000 });
  await isLocked;
  return async () => {
    release();
    await held;
  };
}

async function appWithRoutes(limits: UnitOfWorkLimits, register: (app: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = buildTestFastify();
  await app.register(unitOfWorkRoutes, { unitOfWork: new PrismaUnitOfWork(refusing, limits), actors: noSignedInActor });
  register(app);
  await app.ready();
  return app;
}

describe('unit of work lock and connection limits (#3071)', () => {
  let holder: PrismaClient;

  beforeAll(() => {
    holder = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  });
  afterAll(async () => {
    await holder.$disconnect();
  });

  it('answers a route whose lock read waits past its limit with 503 BUSY_TRY_AGAIN and Retry-After, and keeps none of its writes', async () => {
    const user = await createTestUser({ displayName: 'Locked Member' });
    const email = addressOf('busy-route');
    const locks = rowLocksOver(refusing);
    const app = await appWithRoutes(SHORT_ROUTE, (routes) => {
      routes.post('/writes-then-locks', async () => {
        await refusing.emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
        await locks.member(user.user.id);
        return { ok: true };
      });
    });
    const release = await holdingLock(holder, 'SELECT id FROM "users" WHERE id = $1::uuid FOR UPDATE', user.user.id);

    try {
      const startedAt = Date.now();
      const response = await app.inject({ method: 'POST', url: '/writes-then-locks' });

      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('2');
      expect(response.json()).toMatchObject({ error: { code: 'BUSY_TRY_AGAIN', kind: 'BUSY' } });
      // The published error envelope, as a generated client reads it.
      expect(zErrorEnvelope.safeParse(response.json()).success).toBe(true);
      // It gave up at its own limit, not the unit's 30 s.
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      await release();
      await app.close();
    }
    expect(await suppressed(email)).toBe(false);
  });

  it('until the client reports the Postgres code, answers a route whose model write waits past its lock limit with a 500, and keeps none of its writes', async () => {
    // Pinned as it is now (#3071 ruling): Prisma 6 reports a model call's lock timeout with no
    // code, so it is not mapped by text. With driver adapters (#1308), flip this to 503 BUSY_TRY_AGAIN.
    const email = addressOf('busy-model');
    const other = addressOf('first-write');
    await getPrisma().emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
    const app = await appWithRoutes(SHORT_ROUTE, (routes) => {
      routes.post('/model-write', async () => {
        await refusing.emailSuppression.create({ data: { email: other, suppressionReason: EmailSuppressionReason.BOUNCE } });
        await refusing.emailSuppression.update({ where: { email }, data: { suppressionReason: EmailSuppressionReason.COMPLAINT } });
        return { ok: true };
      });
    });
    const release = await holdingLock(holder, 'SELECT email FROM "email_suppressions" WHERE email = $1 FOR UPDATE', email);

    try {
      const startedAt = Date.now();
      const response = await app.inject({ method: 'POST', url: '/model-write' });

      expect(response.statusCode).toBe(500);
      expect(response.headers['retry-after']).toBeUndefined();
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      await release();
      await app.close();
    }
    expect(await suppressed(other)).toBe(false);
    await expect(getPrisma().emailSuppression.findUniqueOrThrow({ where: { email } })).resolves.toMatchObject({ suppressionReason: EmailSuppressionReason.BOUNCE });
  });

  it('answers a route that cannot get a pooled connection within its wait with 503 BUSY_TRY_AGAIN', async () => {
    // A pool of one, taken by another unit for the whole request.
    const single = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}${process.env.DATABASE_URL?.includes('?') ? '&' : '?'}connection_limit=1` });
    const client = unitOfWorkClient(single, ROUTE_UNIT_OF_WORK);
    const app = buildTestFastify();
    await app.register(unitOfWorkRoutes, { unitOfWork: new PrismaUnitOfWork(client, { ...ROUTE_UNIT_OF_WORK, maxWaitMs: 300 }), actors: noSignedInActor });
    app.post('/needs-a-connection', async () => ({ ok: true }));
    await app.ready();
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let holding: () => void = () => undefined;
    const isHolding = new Promise<void>((resolve) => { holding = resolve; });
    const busy = unitOfWork(client, async () => { holding(); await released; }, ROUTE_UNIT_OF_WORK);
    await isHolding;

    try {
      const response = await app.inject({ method: 'POST', url: '/needs-a-connection' });

      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('2');
      expect(response.json()).toMatchObject({ error: { code: 'BUSY_TRY_AGAIN', kind: 'BUSY' } });
    } finally {
      release();
      await busy;
      await app.close();
      await single.$disconnect();
    }
  });

  it('answers a route whose unit runs past its own time limit with a 500, not 503 BUSY_TRY_AGAIN, and keeps none of its writes', async () => {
    // Prisma's P2028 also reports a transaction that expired, not only a connection wait.
    const email = addressOf('outlasts-its-unit');
    const app = await appWithRoutes({ ...ROUTE_UNIT_OF_WORK, timeoutMs: 300 }, (routes) => {
      routes.post('/outlasts-its-unit', async () => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        await refusing.emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
        return { ok: true };
      });
    });

    try {
      const response = await app.inject({ method: 'POST', url: '/outlasts-its-unit' });

      expect(response.statusCode).toBe(500);
      expect(response.headers['retry-after']).toBeUndefined();
      expect(await suppressed(email)).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('fails a job attempt whose lock read waits past its limit and queues the job again for its retry', async () => {
    const user = await createTestUser({ displayName: 'Locked Job Member' });
    const sportEventId = randomUUID();
    const locks = rowLocksOver(refusing);
    const jobs = integrationOwners(refusing).jobQueue.backgroundJobs;
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: new PrismaUnitOfWork(refusing, { ...JOB_UNIT_OF_WORK, lockTimeoutMs: SHORT_LOCK_MS }),
      jobs: integrationOwners(refusing).jobQueue.jobDelivery,
      logger: fakeLogger(),
      handlers: jobHandlers({
        RELEASE_SPORT_EVENT: async () => {
          await locks.member(user.user.id);
          return { changedCount: 1 };
        },
      }),
      abandonedRuns: { failRunsOfJob: async () => 0 },
    });
    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    const release = await holdingLock(holder, 'SELECT id FROM "users" WHERE id = $1::uuid FOR UPDATE', user.user.id);

    try {
      await runner.drain();
    } finally {
      await release();
    }

    const job = await getPrisma().backgroundJob.findFirstOrThrow({ where: { sportEventId }, select: { status: true, attempts: true, lastError: true } });
    expect(job).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1 });
    expect(job.lastError).toContain('busy');
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });

  it('sets the lock limit for its own transaction alone, so the connection is back on the server default once the unit ends', async () => {
    const inUnit = await unitOfWork(refusing, async () => refusing.$queryRaw<Array<{ value: string }>>`SELECT current_setting('lock_timeout') AS value`, SHORT_ROUTE);
    expect(inUnit).toEqual([{ value: `${SHORT_LOCK_MS}ms` }]);

    // Every connection the pool hands out afterwards reads the default.
    const after = await Promise.all(Array.from({ length: 5 }, () => getPrisma().$queryRaw<Array<{ value: string }>>`SELECT current_setting('lock_timeout') AS value`));
    expect(after.flat().map(({ value }) => value)).toEqual(Array.from({ length: 5 }, () => '0'));
  });
});

/** The threshold the unit of work warns at, as the rule states it: 3 seconds, below a write route's 5 second lock wait. */
const SLOW_AFTER_MS = 3_000;

describe('a unit of work that holds its transaction past the slow threshold (#3739)', () => {
  /** The process clock, which a test moves on inside a unit in place of waiting out the threshold. */
  let skippedMs = 0;
  /** What each `unitOfWork.slow` warning said, in order. */
  let slow: Array<Readonly<Record<string, unknown>>> = [];
  const slowUnits = () => slow;
  const holdPastThreshold = async (email: string): Promise<void> => {
    await refusing.emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
    skippedMs += SLOW_AFTER_MS;
  };

  beforeEach(() => {
    slow = [];
    logUnitOfWorkFailuresTo({
      error: ({ err }) => { throw err; },
      warn: ({ action, data }) => { if (action === 'unitOfWork.slow') slow.push(data); },
    });
    const clock = performance.now.bind(performance);
    jest.spyOn(performance, 'now').mockImplementation(() => clock() + skippedMs);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    logUnitOfWorkFailuresTo(fakeLogger());
  });

  it('warns of a write route\'s slow unit by its method and route pattern, and says nothing of a quick request to the same route', async () => {
    const app = await appWithRoutes(ROUTE_UNIT_OF_WORK, (routes) => {
      routes.post<{ Params: { label: string }; Querystring: { slow?: string } }>('/suppressions/:label', async (request) => {
        const email = `${request.params.label}${DOMAIN}`;
        if (request.query.slow === undefined) await refusing.emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
        else await holdPastThreshold(email);
        return { ok: true };
      });
    });
    try {
      expect((await app.inject({ method: 'POST', url: '/suppressions/quick-route' })).statusCode).toBe(200);
      expect(slowUnits()).toEqual([]);

      expect((await app.inject({ method: 'POST', url: '/suppressions/slow-route?slow=1' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }

    expect(slowUnits()).toEqual([expect.objectContaining({ entry: 'route', name: 'POST /suppressions/:label', slowAfterMs: SLOW_AFTER_MS })]);
    // The slow unit still committed: the warning reports it, and refuses nothing.
    expect(await suppressed(`slow-route${DOMAIN}`)).toBe(true);
  });

  it('warns of a job\'s slow part by the job\'s type and the part, and not of its quick part or closing write', async () => {
    const sportLeagueId = randomUUID();
    const jobs = integrationOwners(refusing).jobQueue.backgroundJobs;
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: new PrismaUnitOfWork(refusing, JOB_UNIT_OF_WORK),
      jobs: integrationOwners(refusing).jobQueue.jobDelivery,
      logger: fakeLogger(),
      handlers: jobHandlers({
        SYNC_LEAGUE_EVENTS: {
          parts: () => Promise.resolve({
            parts: [
              { name: 'quick', write: async () => { await refusing.emailSuppression.create({ data: { email: addressOf('quick-part'), suppressionReason: EmailSuppressionReason.BOUNCE } }); } },
              { name: 'slow', write: () => holdPastThreshold(addressOf('slow-part')) },
            ],
            close: () => Promise.resolve({ changedCount: 2 }),
          }),
        },
      }),
      abandonedRuns: { failRunsOfJob: async () => 0 },
    });
    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, {}))]), JOB_UNIT_OF_WORK);

    await runner.drain();

    const job = await getPrisma().backgroundJob.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true, status: true } });
    expect(job.status).toBe(BackgroundJobStatus.SUCCEEDED);
    expect(slowUnits()).toEqual([expect.objectContaining({ entry: 'job', name: 'SYNC_LEAGUE_EVENTS', part: 'slow', jobId: job.id })]);
    await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId } });
  });

  it('warns of a sweep\'s slow run by the sweep\'s label', async () => {
    const email = addressOf('slow-sweep');
    const sweep = lockedSweeps(testJobStarts, { recheckMs: TEST_TUNING.checkEvery.fastMs })({
      lockKey: uniqueJobLockKey(),
      jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
      unitOfWork: new PrismaUnitOfWork(refusing, JOB_UNIT_OF_WORK),
      intervalMs: 60_000,
      label: 'slow unit test sweep',
    }, () => holdPastThreshold(email));

    await sweep.run();

    expect(slowUnits()).toEqual([expect.objectContaining({ entry: 'sweep', name: 'slow unit test sweep' })]);
    expect(await suppressed(email)).toBe(true);
  });
});

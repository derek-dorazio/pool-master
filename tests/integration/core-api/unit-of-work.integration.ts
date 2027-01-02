/**
 * The unit of work (#3005): every write route and every job commits its writes together or not
 * at all, a GET runs with no transaction and may not write, and what leaves the process waits for
 * the commit.
 */
import { randomUUID } from 'node:crypto';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import type { FastifyInstance } from 'fastify';
import { buildTestFastify } from '../../support/test-fastify';
import type { PrismaClient } from '@prisma/client';
import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, EmailSuppressionReason, JobErrorType, ProviderCode } from '@poolmaster/shared/domain';
import {
  asWriteRoute,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationOwners,
} from '../helpers';
import { afterCommit, inUnitOfWork, logUnitOfWorkFailuresTo, mayFailOnConstraint, keepWhateverTheOutcome, outsideUnitOfWork, unitOfWork, unitOfWorkClient } from '../../../packages/core-api/src/core/unit-of-work';
import { unitOfWorkRoutes } from '../../../packages/core-api/src/plugins/unit-of-work';
import { leavingTheProcess } from '../../../packages/core-api/src/core/outbound';
import { globalErrorHandler, type ErrorLike } from '../../../packages/core-api/src/core/error-handler';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { memoizedRead, runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { releaseSportEventJob } from '../../../packages/core-api/src/modules/events/release-sport-event-job';
import { BackgroundJobQueue, BackgroundJobRunner, DISCARD_BACKGROUND_JOB, QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs';
import { checkProviderFindingsJob } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-job';
import { SyncLeagueEventsOf, syncLeagueEventsJob } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { jobHandlers, testCurrentJobStart, testJobStarts, asTestLaidJob } from '../../support/in-memory-background-jobs';
import { callsLogging, fakeLogger, loggedEntries } from '../../support/fake-logger';
import { expectingRefusedWrite } from '../refused-write-collector';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK, TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

/** These apps register no auth guard, so no request has a signed-in actor whose row the unit would hold. */
const noSignedInActor = { holdActor: (): Promise<boolean> => Promise.reject(new Error('A request in this test had a signed-in actor')) };

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const DOMAIN = '@unit-of-work.integration.test';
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

function suppress(client: PrismaClient, email: string) {
  return client.emailSuppression.create({ data: { email, suppressionReason: EmailSuppressionReason.BOUNCE } });
}

async function suppressed(email: string): Promise<boolean> {
  return (await getPrisma().emailSuppression.findUnique({ where: { email } })) !== null;
}

async function appWithRoutes(register: (app: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = buildTestFastify();
  await app.register(unitOfWorkRoutes, { unitOfWork: new PrismaUnitOfWork(refusing, ROUTE_UNIT_OF_WORK), actors: noSignedInActor });
  register(app);
  await app.ready();
  return app;
}

describe('unit of work for routes', () => {
  it('rolls back every write a POST made when its handler throws after writing', async () => {
    const first = addressOf('first');
    const second = addressOf('second');
    const app = await appWithRoutes((routes) => {
      routes.post('/writes-then-fails', async () => {
        await suppress(refusing, first);
        await suppress(refusing, second);
        throw new Error('fails after two writes');
      });
    });

    const response = await app.inject({ method: 'POST', url: '/writes-then-fails' });

    expect(response.statusCode).toBe(500);
    expect(await suppressed(first)).toBe(false);
    expect(await suppressed(second)).toBe(false);
    await app.close();
  });

  it('commits a POST\'s writes together when its handler answers', async () => {
    const first = addressOf('first');
    const second = addressOf('second');
    const app = await appWithRoutes((routes) => {
      routes.post('/writes-two', async () => {
        await suppress(refusing, first);
        await suppress(refusing, second);
        return { ok: true };
      });
    });

    const response = await app.inject({ method: 'POST', url: '/writes-two' });

    expect(response.statusCode).toBe(200);
    expect(await suppressed(first)).toBe(true);
    expect(await suppressed(second)).toBe(true);
    await app.close();
  });

  it('sends a reply the handler sent itself only after its writes commit, so the row is there when the answer arrives', async () => {
    const email = addressOf('sent');
    let seenWhenSent: boolean | undefined;
    const app = await appWithRoutes((routes) => {
      routes.post('/sends', async (_request, reply) => {
        await suppress(refusing, email);
        return reply.code(201).send({ ok: true });
      });
      routes.addHook('onSend', async (_request, _reply, payload) => {
        seenWhenSent = await suppressed(email);
        return payload;
      });
    });

    const response = await app.inject({ method: 'POST', url: '/sends' });

    expect(response.statusCode).toBe(201);
    expect(seenWhenSent).toBe(true);
    await app.close();
  });

  it('never sends a reply the handler sent before it threw, answering the error and writing nothing', async () => {
    const email = addressOf('sent-then-fails');
    const app = await appWithRoutes((routes) => {
      routes.post('/sends-then-fails', async (_request, reply) => {
        await suppress(refusing, email);
        void reply.code(201).send({ ok: true });
        throw new Error('fails after sending');
      });
    });

    const response = await app.inject({ method: 'POST', url: '/sends-then-fails' });

    expect(response.statusCode).toBe(500);
    expect(await suppressed(email)).toBe(false);
    await app.close();
  });

  it('rolls back the writes of a handler that catches its error and answers a refusal itself, sending that refusal', async () => {
    const email = addressOf('answers-refusal');
    const app = await appWithRoutes((routes) => {
      routes.post('/writes-then-refuses', async (_request, reply) => {
        await suppress(refusing, email);
        return reply.code(400).send({ error: 'REFUSED' });
      });
    });

    const response = await app.inject({ method: 'POST', url: '/writes-then-refuses' });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'REFUSED' });
    expect(await suppressed(email)).toBe(false);
    await app.close();
  });

  it('runs a GET with no transaction and a PUT, PATCH and DELETE inside one', async () => {
    const seen: Record<string, boolean> = {};
    const app = await appWithRoutes((routes) => {
      routes.route({
        method: ['GET', 'PUT', 'PATCH', 'DELETE'],
        url: '/where',
        handler: async (request) => {
          seen[request.method] = inUnitOfWork();
          return {};
        },
      });
    });

    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'] as const) {
      await app.inject({ method, url: '/where' });
    }

    expect(seen).toEqual({ GET: false, PUT: true, PATCH: true, DELETE: true });
    await app.close();
  });

  it('refuses a write a GET handler makes with a 500 coded WRITE_OUTSIDE_UNIT_OF_WORK, logs the route and the model, and writes nothing', async () => {
    const email = addressOf('get');
    const logger = fakeLogger();
    const app = await appWithRoutes((routes) => {
      routes.setErrorHandler((error: ErrorLike, request, reply) => {
        request.contextLogger = logger;
        globalErrorHandler(error, request, reply);
      });
      routes.get('/writes', async () => {
        await suppress(refusing, email);
        return {};
      });
    });

    let answered: { status: number; code: string } | undefined;
    await expectingRefusedWrite({ model: 'emailSuppression', operation: 'create' }, async () => {
      const response = await app.inject({ method: 'GET', url: '/writes' });
      answered = { status: response.statusCode, code: response.json<{ error: { code: string } }>().error.code };
    });

    expect(answered).toEqual({ status: 500, code: 'WRITE_OUTSIDE_UNIT_OF_WORK' });
    expect(loggedEntries(logger.error)).toEqual([expect.objectContaining({ errorCode: 'WRITE_OUTSIDE_UNIT_OF_WORK' })]);
    expect(loggedEntries(logger.error)[0]).toMatchObject({ errorCode: 'WRITE_OUTSIDE_UNIT_OF_WORK', err: { model: 'emailSuppression', operation: 'create' }, data: { route: '/writes' } });
    expect(await suppressed(email)).toBe(false);
    await app.close();
  });

  it('runs a POST declared to change nothing as a read, so a write it makes is refused and nothing is written', async () => {
    const email = addressOf('changes-nothing');
    let refused: unknown;
    let wrapped: boolean | undefined;
    const app = await appWithRoutes((routes) => {
      routes.post('/preview', { changesNothing: true }, async () => {
        wrapped = inUnitOfWork();
        try {
          await suppress(refusing, email);
        } catch (error) {
          refused = error;
          throw error;
        }
        return {};
      });
    });

    let statusCode: number | undefined;
    await expectingRefusedWrite({ model: 'emailSuppression', operation: 'create' }, async () => { statusCode = (await app.inject({ method: 'POST', url: '/preview' })).statusCode; });

    expect(wrapped).toBe(false);
    expect(statusCode).toBe(500);
    expect(refused).toMatchObject({ name: 'WriteOutsideUnitOfWorkError' });
    expect(await suppressed(email)).toBe(false);
    await app.close();
  });

  it('leaves a route marked to open its own units of work unwrapped, so its writes outside one are refused', async () => {
    let wrapped: boolean | undefined;
    const app = await appWithRoutes((routes) => {
      routes.post('/own', { config: { unitOfWork: 'own' } }, async () => {
        wrapped = inUnitOfWork();
        return {};
      });
    });

    await app.inject({ method: 'POST', url: '/own' });

    expect(wrapped).toBe(false);
    await app.close();
  });
});

describe('unit of work helpers', () => {
  it('runs afterCommit hooks only once the writes commit, and never for a unit of work that rolls back', async () => {
    const ran: string[] = [];
    await unitOfWork(refusing, async () => {
      await suppress(refusing, addressOf('commits'));
      afterCommit(() => ran.push('committed'));
      expect(ran).toEqual([]);
    }, JOB_UNIT_OF_WORK);
    await expect(unitOfWork(refusing, async () => {
      afterCommit(() => ran.push('rolled back'));
      throw new Error('rolls back');
    }, JOB_UNIT_OF_WORK)).rejects.toThrow('rolls back');

    expect(ran).toEqual(['committed']);
  });

  it('joins a unit of work opened inside an open one, so the outer one\'s failure rolls back the inner one\'s writes', async () => {
    const inner = addressOf('inner');
    await expect(unitOfWork(refusing, async () => {
      await refusing.$transaction(async (tx) => {
        await suppress(tx as PrismaClient, inner);
      });
      throw new Error('outer fails');
    }, JOB_UNIT_OF_WORK)).rejects.toThrow('outer fails');

    expect(await suppressed(inner)).toBe(false);
  });

  it('runs a raw statement called on the app client inside a unit of work on that unit\'s transaction, so a row lock it takes is held until the commit', async () => {
    const transactionOf = async (client: Pick<PrismaClient, '$queryRaw'>): Promise<string> => {
      const rows = await client.$queryRaw<Array<{ id: string }>>`SELECT txid_current()::text AS id`;
      return rows[0]?.id ?? '';
    };

    const seen = await unitOfWork(refusing, async () => {
      const first = await transactionOf(refusing);
      const second = await transactionOf(refusing);
      const joined = await refusing.$transaction((tx) => transactionOf(tx));
      return { first, second, joined };
    }, JOB_UNIT_OF_WORK);

    expect(seen.first).not.toBe('');
    expect(seen.second).toBe(seen.first);
    expect(seen.joined).toBe(seen.first);
  });

  it('refuses a write with no unit of work open with an error naming the model and the operation', async () => {
    const refused = await expectingRefusedWrite({ model: 'emailSuppression', operation: 'create' }, () => suppress(refusing, addressOf('outside')));

    expect(refused).toMatchObject({ code: 'WRITE_OUTSIDE_UNIT_OF_WORK', model: 'emailSuppression', operation: 'create' });
  });

  it('keeps no read made inside a unit of work and forgets a key again at the commit', async () => {
    const cache = new ReadCache<string>(60_000);
    const now = new Date();
    await unitOfWork(refusing, async () => {
      expect(await cache.get('inside', now, async () => 'uncommitted')).toBe('uncommitted');
      cache.forget('key');
      // A read outside the unit of work, before its commit, still sees the old rows.
      await outsideUnitOfWork(() => cache.get('key', now, async () => 'old'));
    }, JOB_UNIT_OF_WORK);

    expect(await cache.get('inside', now, async () => 'committed')).toBe('committed');
    expect(await cache.get('key', now, async () => 'new')).toBe('new');
  });
});

describe('a write whose constraint failure the caller answers', () => {
  it('undoes only the refused write: the error reaches the caller, the next query works, and the earlier write commits', async () => {
    const kept = addressOf('kept');
    const after = addressOf('after');
    await unitOfWork(refusing, async () => {
      await suppress(refusing, kept);
      // The same address again: its unique key refuses it.
      await expect(mayFailOnConstraint(() => suppress(refusing, kept))).rejects.toMatchObject({ code: 'P2002' });
      await suppress(refusing, after);
    }, JOB_UNIT_OF_WORK);

    expect(await suppressed(kept)).toBe(true);
    expect(await suppressed(after)).toBe(true);
  });

  it('refuses one started beside another still open in the same unit of work, writing nothing', async () => {
    const first = addressOf('beside-first');
    const second = addressOf('beside-second');
    await expect(unitOfWork(refusing, async () => {
      await Promise.all([
        mayFailOnConstraint(() => suppress(refusing, first)),
        mayFailOnConstraint(() => suppress(refusing, second)),
      ]);
    }, JOB_UNIT_OF_WORK)).rejects.toThrow(/ran beside another/);

    expect(await suppressed(first)).toBe(false);
    expect(await suppressed(second)).toBe(false);
  });
});

describe('a step undone in a unit of work (#3061)', () => {
  it('drops the after-commit hooks queued inside an undone step and runs those of a kept step and of the unit around it', async () => {
    const ran: string[] = [];
    const kept = addressOf('hooks-kept');
    await unitOfWork(refusing, async () => {
      afterCommit(() => ran.push('before'));
      await suppress(refusing, kept);
      await expect(mayFailOnConstraint(async () => {
        afterCommit(() => ran.push('undone'));
        await suppress(refusing, kept);
      })).rejects.toMatchObject({ code: 'P2002' });
      await mayFailOnConstraint(async () => { afterCommit(() => ran.push('kept step')); });
      afterCommit(() => ran.push('after'));
    }, JOB_UNIT_OF_WORK);

    expect(ran).toEqual(['before', 'kept step', 'after']);
  });

  it('forgets a read remembered inside an undone step, which saw rows that are gone, and keeps one from a kept step', async () => {
    const loads: string[] = [];
    const load = (label: string) => async () => { loads.push(label); return label; };
    const taken = addressOf('memo');
    await runWithReadMemo(() => unitOfWork(refusing, async () => {
      await suppress(refusing, taken);
      await expect(mayFailOnConstraint(async () => {
        await memoizedRead(refusing, 'undone-read', load('undone'));
        await suppress(refusing, taken);
      })).rejects.toMatchObject({ code: 'P2002' });
      await mayFailOnConstraint(() => memoizedRead(refusing, 'kept-read', load('kept')));

      await expect(memoizedRead(refusing, 'undone-read', load('undone again'))).resolves.toBe('undone again');
      await expect(memoizedRead(refusing, 'kept-read', load('kept again'))).resolves.toBe('kept');
    }, JOB_UNIT_OF_WORK));

    expect(loads).toEqual(['undone', 'kept', 'undone again']);
  });

  it('refuses UnitOfWork.runOrUndo with no unit of work open, and undoes only its step inside one', async () => {
    const port = new PrismaUnitOfWork(refusing, JOB_UNIT_OF_WORK);
    const alone = addressOf('or-undo-alone');
    const kept = addressOf('or-undo-kept');

    await expect(port.runOrUndo(() => suppress(refusing, alone))).rejects.toThrow(/needs an open unit of work/);
    await port.run(async () => {
      await suppress(refusing, kept);
      await expect(port.runOrUndo(() => suppress(refusing, kept))).rejects.toMatchObject({ code: 'P2002' });
    });

    expect(await suppressed(alone)).toBe(false);
    expect(await suppressed(kept)).toBe(true);
  });
});

describe('failures a unit of work reports rather than throws', () => {
  afterEach(() => { logUnitOfWorkFailuresTo(fakeLogger()); });

  it('runs every after-commit hook and keeps the commit when one hook throws, logging it', async () => {
    const logger = fakeLogger();
    logUnitOfWorkFailuresTo(logger);
    const email = addressOf('hook-throws');
    const ran: string[] = [];

    await unitOfWork(refusing, async () => {
      await suppress(refusing, email);
      afterCommit(() => { throw new Error('a hook fails'); });
      afterCommit(() => ran.push('next hook'));
    }, JOB_UNIT_OF_WORK);

    expect(await suppressed(email)).toBe(true);
    expect(ran).toEqual(['next hook']);
    expect(callsLogging(logger.error, 'unitOfWork.afterCommit.failed')).toHaveLength(1);
  });

  it('writes a kept record after the unit of work that asked for it rolls back, while that unit\'s own write is gone', async () => {
    const own = addressOf('kept-own-rolled-back');
    const kept = addressOf('kept-after-rollback');

    await expect(unitOfWork(refusing, async () => {
      await suppress(refusing, own);
      await keepWhateverTheOutcome(() => suppress(refusing, kept));
      throw new Error('the work fails');
    }, JOB_UNIT_OF_WORK)).rejects.toThrow('the work fails');

    expect(await suppressed(own)).toBe(false);
    expect(await suppressed(kept)).toBe(true);
  });

  it('writes a kept record after the unit of work that asked for it commits, so a caller that catches the error thrown after it loses nothing', async () => {
    const own = addressOf('kept-own-committed');
    const kept = addressOf('kept-after-commit');

    await unitOfWork(refusing, async () => {
      await suppress(refusing, own);
      await keepWhateverTheOutcome(() => suppress(refusing, kept));
      expect(await suppressed(kept)).toBe(false);
    }, JOB_UNIT_OF_WORK);

    expect(await suppressed(own)).toBe(true);
    expect(await suppressed(kept)).toBe(true);
  });

  it('writes a kept record at once when no unit of work is open', async () => {
    const kept = addressOf('kept-outside');

    await keepWhateverTheOutcome(() => unitOfWork(refusing, () => suppress(refusing, kept), JOB_UNIT_OF_WORK));

    expect(await suppressed(kept)).toBe(true);
  });

  it('throws the work\'s own error when the kept record fails after its rollback, logging the record\'s failure', async () => {
    const logger = fakeLogger();
    logUnitOfWorkFailuresTo(logger);

    await expect(unitOfWork(refusing, async () => {
      await keepWhateverTheOutcome(async () => { throw new Error('the record fails'); });
      throw new Error('the work fails');
    }, JOB_UNIT_OF_WORK)).rejects.toThrow('the work fails');

    expect(callsLogging(logger.error, 'unitOfWork.keptWrite.failed')).toHaveLength(1);
  });

  it('still answers with the work\'s result when the kept record fails after its commit, logging the record\'s failure', async () => {
    const logger = fakeLogger();
    logUnitOfWorkFailuresTo(logger);
    const own = addressOf('kept-fails-own');

    const answer = await unitOfWork(refusing, async () => {
      await suppress(refusing, own);
      await keepWhateverTheOutcome(async () => { throw new Error('the record fails'); });
      return 'answered';
    }, JOB_UNIT_OF_WORK);

    expect(answer).toBe('answered');
    expect(await suppressed(own)).toBe(true);
    expect(callsLogging(logger.error, 'unitOfWork.keptWrite.failed')).toHaveLength(1);
  });
});

describe('unit of work for jobs', () => {
  it('rolls back a job\'s writes and the jobs it queued when its handler throws, and records the failure', async () => {
    const email = addressOf('job');
    const sportEventId = randomUUID();
    const followUpEventId = randomUUID();
    const { queue, runWith } = integrationBackgroundJobs();
    const runner = runWith({
      RELEASE_SPORT_EVENT: async () => {
        await suppress(getAppPrismaRefusing(), email);
        await queue.enqueueAll([releaseSportEventJob(queue, followUpEventId)]);
        throw new Error('fails after writing');
      },
    });

    await asWriteRoute(() => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]));
    await runner.drain();

    expect(await suppressed(email)).toBe(false);
    const rows = await getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.RELEASE_SPORT_EVENT, sportEventId: { in: [sportEventId, followUpEventId] } },
      select: { sportEventId: true, status: true, lastError: true },
    });
    expect(rows).toEqual([expect.objectContaining({ sportEventId, lastError: expect.stringContaining('fails after writing') as unknown })]);
    expect(rows[0]?.status).not.toBe(BackgroundJobStatus.SUCCEEDED);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId: { in: [sportEventId, followUpEventId] } } });
  });
});

describe('calls that leave the process (#3005)', () => {
  it('refuses a call that leaves the process inside a unit of work before it starts, and the unit rolls back', async () => {
    const email = addressOf('outbound-inside');
    let called = false;
    const refused = await unitOfWork(refusing, async () => {
      await suppress(refusing, email);
      leavingTheProcess('test.call', () => { called = true; });
    }, JOB_UNIT_OF_WORK).then(() => undefined, (error: unknown) => error);

    expect({ called, refused }).toEqual({ called: false, refused: expect.objectContaining({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', what: 'test.call' }) as unknown });
    expect(await suppressed(email)).toBe(false);
  });

  it('runs the same call from the unit\'s afterCommit hook, once its writes are committed', async () => {
    const email = addressOf('outbound-after-commit');
    let call: Promise<boolean> | undefined;
    await unitOfWork(refusing, async () => {
      await suppress(refusing, email);
      afterCommit(() => { call = leavingTheProcess('test.call', () => suppressed(email)); });
    }, JOB_UNIT_OF_WORK);

    expect(await call).toBe(true);
  });

  it('refuses a call out from a job whose handler runs in one unit of work, so the job fails and its writes roll back', async () => {
    const email = addressOf('job-outbound');
    const sportEventId = randomUUID();
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      RELEASE_SPORT_EVENT: async () => {
        await suppress(refusing, email);
        await leavingTheProcess('test.call', () => Promise.resolve());
        return DISCARD_BACKGROUND_JOB;
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect(await suppressed(email)).toBe(false);
    const rows = await getPrisma().backgroundJob.findMany({ where: { sportEventId }, select: { lastError: true } });
    expect(rows).toEqual([{ lastError: expect.stringContaining('leaves the process ran inside a unit of work') as unknown }]);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });
});

describe('a job that fetches, then writes (#3005)', () => {
  it('runs the fetch with no unit of work open, so it may call out, and commits the write it answers with the job\'s outcome', async () => {
    const email = addressOf('fetch-then-write');
    const sportEventId = randomUUID();
    const seen: { fetchInUnit?: boolean; writeInUnit?: boolean } = {};
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      RELEASE_SPORT_EVENT: {
        fetch: async () => {
          seen.fetchInUnit = inUnitOfWork();
          const fetched = await leavingTheProcess('test.call', () => Promise.resolve(email));
          return async () => {
            seen.writeInUnit = inUnitOfWork();
            await suppress(refusing, fetched);
            return { changedCount: 1 };
          };
        },
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect(seen).toEqual({ fetchInUnit: false, writeInUnit: true });
    expect(await suppressed(email)).toBe(true);
    await expect(getPrisma().backgroundJob.findMany({ where: { sportEventId }, select: { status: true } })).resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED }]);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });

  it('refuses a write in the fetch, so the job fails with nothing written and its write never runs', async () => {
    const email = addressOf('fetch-writes');
    const sportEventId = randomUUID();
    let wrote = false;
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      RELEASE_SPORT_EVENT: {
        fetch: async () => {
          await suppress(refusing, email);
          return () => { wrote = true; return Promise.resolve({ changedCount: 0 }); };
        },
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    await expectingRefusedWrite({ model: 'emailSuppression', operation: 'create' }, () => runner.drain());

    expect({ wrote, suppressed: await suppressed(email) }).toEqual({ wrote: false, suppressed: false });
    const rows = await getPrisma().backgroundJob.findMany({ where: { sportEventId }, select: { lastError: true } });
    expect(rows).toEqual([{ lastError: expect.stringContaining('A write ran outside a unit of work') as unknown }]);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });

  it('keeps none of the write\'s rows when it throws after writing, and refuses a call out from it', async () => {
    const kept = addressOf('write-throws');
    const calledOut = addressOf('write-calls-out');
    const throwing = randomUUID();
    const callingOut = randomUUID();
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      RELEASE_SPORT_EVENT: {
        fetch: (payload) => Promise.resolve(async () => {
          if (payload.sportEventId === throwing) {
            await suppress(refusing, kept);
            throw new Error('fails after writing');
          }
          await suppress(refusing, calledOut);
          await leavingTheProcess('test.call', () => Promise.resolve());
          return { changedCount: 1 };
        }),
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([throwing, callingOut].map((sportEventId) => asTestLaidJob(() => releaseSportEventJob(queue, sportEventId)))), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect([await suppressed(kept), await suppressed(calledOut)]).toEqual([false, false]);
    const rows = await getPrisma().backgroundJob.findMany({ where: { sportEventId: { in: [throwing, callingOut] } }, select: { sportEventId: true, lastError: true } });
    expect(new Map(rows.map((row) => [row.sportEventId, row.lastError]))).toEqual(new Map([
      [throwing, expect.stringContaining('fails after writing') as unknown],
      [callingOut, expect.stringContaining('leaves the process ran inside a unit of work') as unknown],
    ]));
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId: { in: [throwing, callingOut] } } });
  });

  it('writes nothing when the fetch fails, and fetches again on the job\'s next try', async () => {
    const email = addressOf('fetch-fails-once');
    const sportEventId = randomUUID();
    let fetches = 0;
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      RELEASE_SPORT_EVENT: {
        fetch: async () => {
          fetches += 1;
          if (fetches === 1) throw new Error('the provider is down');
          return async () => {
            await suppress(refusing, email);
            return { changedCount: 1 };
          };
        },
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect({ fetches, suppressed: await suppressed(email) }).toEqual({ fetches: 1, suppressed: false });
    await expect(getPrisma().backgroundJob.findMany({ where: { sportEventId }, select: { status: true, attempts: true, lastError: true } }))
      .resolves.toEqual([{ status: BackgroundJobStatus.QUEUED, attempts: 1, lastError: expect.stringContaining('the provider is down') as unknown }]);

    await getPrisma().backgroundJob.updateMany({ where: { sportEventId }, data: { runAt: new Date() } });
    await runner.drain();

    expect({ fetches, suppressed: await suppressed(email) }).toEqual({ fetches: 2, suppressed: true });
    await expect(getPrisma().backgroundJob.findMany({ where: { sportEventId }, select: { status: true } })).resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED }]);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });
});

/** The findings check's jobs: the type with no items these tests run in parts. */
const FINDINGS_CHECK_JOBS = { type: BackgroundJobType.CHECK_PROVIDER_FINDINGS };

/** Queues one findings check, the only one of its type, as the sync tick queues it. */
async function queueFindingsCheck(queue: BackgroundJobQueue): Promise<void> {
  await getPrisma().backgroundJob.deleteMany({ where: FINDINGS_CHECK_JOBS });
  await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => checkProviderFindingsJob(scheduleDoorOf(queue, JobSchedule.SYNC_TICK), { providerCode: ProviderCode.TEST_DATA }, {}))]), JOB_UNIT_OF_WORK);
}

describe('a job in parts (#3005)', () => {
  it('runs each part\'s fetch with no unit of work open and its write in a unit of its own, and commits the closing write with the job\'s outcome', async () => {
    const [first, second, closing] = ['part-one', 'part-two', 'parts-close'].map(addressOf);
    const seen: string[] = [];
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      CHECK_PROVIDER_FINDINGS: {
        parts: async () => ({
          parts: [
            {
              name: 'one',
              fetch: async () => {
                seen.push(`one fetch in unit: ${inUnitOfWork()}`);
                const fetched = await leavingTheProcess('test.call', () => Promise.resolve(first));
                return async () => {
                  seen.push(`one write in unit: ${inUnitOfWork()}`);
                  await suppress(refusing, fetched);
                };
              },
            },
            {
              name: 'two',
              write: async () => {
                // The first part's unit has committed before the second begins.
                seen.push(`one committed before two: ${await suppressed(first)}`);
                await suppress(refusing, second);
              },
            },
          ],
          close: async (failed) => {
            seen.push(`close in unit: ${inUnitOfWork()}, failed: ${failed.length}`);
            await suppress(refusing, closing);
            return { changedCount: 2 };
          },
        }),
      },
    });

    await queueFindingsCheck(queue);
    await runner.drain();

    expect(seen).toEqual(['one fetch in unit: false', 'one write in unit: true', 'one committed before two: true', 'close in unit: true, failed: 0']);
    expect([await suppressed(first), await suppressed(second), await suppressed(closing)]).toEqual([true, true, true]);
    await expect(getPrisma().backgroundJob.findMany({ where: FINDINGS_CHECK_JOBS, select: { status: true, changedCount: true } })).resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED, changedCount: 2 }]);
    await getPrisma().backgroundJob.deleteMany({ where: FINDINGS_CHECK_JOBS });
  });

  it('undoes a failed part alone, still runs the parts after it, keeps the closing write naming it, and fails a job whose type has no items with that part\'s error', async () => {
    const [before, failing, after, closing] = ['before-failed', 'failed-part', 'after-failed', 'failed-close'].map(addressOf);
    let told: string[] = [];
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      CHECK_PROVIDER_FINDINGS: {
        parts: async () => ({
          parts: [
            { name: 'before', write: async () => { await suppress(refusing, before); } },
            { name: 'failing', write: async () => { await suppress(refusing, failing); throw new Error('this part fails after writing'); } },
            { name: 'fetch fails', fetch: () => Promise.reject(new Error('this part cannot be fetched')) },
            { name: 'after', write: async () => { await suppress(refusing, after); } },
          ],
          close: async (failed) => {
            told = failed.map((part) => part.name);
            await suppress(refusing, closing);
            return { changedCount: 2 };
          },
        }),
      },
    });

    await queueFindingsCheck(queue);
    await runner.drain();

    expect(told).toEqual(['failing', 'fetch fails']);
    expect([await suppressed(before), await suppressed(failing), await suppressed(after), await suppressed(closing)]).toEqual([true, false, true, true]);
    await expect(getPrisma().backgroundJob.findMany({ where: FINDINGS_CHECK_JOBS, select: { status: true, lastError: true } }))
      .resolves.toEqual([{ status: BackgroundJobStatus.FAILED, lastError: expect.stringContaining('this part fails after writing') as unknown }]);
    await getPrisma().backgroundJob.deleteMany({ where: FINDINGS_CHECK_JOBS });
  });

  it('ends a job whose type has items completed with item errors when one part failed: the other parts, the closing write, the jobs it queues and the failed item are all saved, and it is not queued again', async () => {
    const [before, failing, after, closing] = ['items-before', 'items-failed', 'items-after', 'items-close'].map(addressOf);
    const sportLeagueId = randomUUID();
    const followUpEventId = randomUUID();
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      SYNC_LEAGUE_EVENTS: {
        parts: async () => ({
          parts: [
            { name: 'before', write: async () => { await suppress(refusing, before); } },
            { name: 'failing', write: async () => { await suppress(refusing, failing); throw new Error('this Season cannot be written'); } },
            { name: 'after', write: async () => { await suppress(refusing, after); } },
          ],
          close: async (failed) => {
            await suppress(refusing, closing);
            return new QueuesJobs([releaseSportEventJob(queue, followUpEventId)], () => ({
              changedCount: 2,
              result: { syncRunId: 'run-1' },
              itemErrors: { done: 2, failed: failed.map((part) => ({ name: part.name, subjectId: sportLeagueId, errorType: JobErrorType.OTHER, error: String(part.error) })) },
            }));
          },
        }),
      },
      RELEASE_SPORT_EVENT: async () => ({ changedCount: 0 }),
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, {}))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect([await suppressed(before), await suppressed(failing), await suppressed(after), await suppressed(closing)]).toEqual([true, false, true, true]);
    const job = await getPrisma().backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId } });
    expect(job).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 1, changedCount: 2, lastError: null, errorType: null });
    expect(job.completedAt).not.toBeNull();
    expect(job.result).toMatchObject({ syncRunId: 'run-1' });
    expect(keptItemErrorsIn(job.result)).toEqual({ count: 1, items: [{ name: 'failing', subjectId: sportLeagueId, errorType: JobErrorType.OTHER, error: 'Error: this Season cannot be written' }] });
    // The job it queued ran, and nothing queued the sync again.
    await expect(getPrisma().backgroundJob.findMany({ where: { sportEventId: followUpEventId }, select: { status: true } })).resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED }]);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId } })).resolves.toBe(1);
    await getPrisma().backgroundJob.deleteMany({ where: { OR: [{ sportLeagueId }, { sportEventId: followUpEventId }] } });
  });

  it('fails a job whose type has items when not one part could be written and the first failed for good, keeping the closing write, the failed items and their count, and queueing none of its jobs', async () => {
    const closing = addressOf('no-item-close');
    const sportLeagueId = randomUUID();
    const { queue, runWith } = integrationBackgroundJobs(refusing);
    const runner = runWith({
      SYNC_LEAGUE_EVENTS: {
        parts: async () => ({
          parts: [
            // A failure no retry would fix, so the queue does not try the job again and this try is its last.
            { name: 'one', write: () => Promise.reject(new PermanentBackgroundJobError('Season one cannot be written')) },
            { name: 'two', fetch: () => Promise.reject(new Error('Season two cannot be read')) },
          ],
          close: async (failed) => {
            await suppress(refusing, closing);
            return { changedCount: 0, itemErrors: { done: 0, failed: failed.map((part) => ({ name: part.name, errorType: JobErrorType.OTHER, error: String(part.error) })) } };
          },
        }),
      },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, {}))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect(await suppressed(closing)).toBe(true);
    const job = await getPrisma().backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId } });
    expect(job).toMatchObject({ status: BackgroundJobStatus.FAILED, attempts: 1, itemErrorCount: 2, errorType: JobErrorType.NO_ITEM_DONE, lastError: 'Not one item was done: 2 failed, the first one: PermanentBackgroundJobError: Season one cannot be written' });
    expect(keptItemErrorsIn(job.result)?.items.map((item) => item.name)).toEqual(['one', 'two']);
    await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId } });
  });
});

describe('unit of work for a job that lost its claim', () => {
  it('keeps none of the writes of a try whose job was claimed again before its outcome was recorded, and logs the lost claim', async () => {
    const email = addressOf('claim-lost');
    const sportEventId = randomUUID();
    const logger = fakeLogger();
    const jobs = integrationOwners(refusing).jobQueue.backgroundJobs;
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const runner = new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: new PrismaUnitOfWork(refusing, JOB_UNIT_OF_WORK),
      jobs: integrationOwners(refusing).jobQueue.jobDelivery,
      logger,
      handlers: jobHandlers({
        RELEASE_SPORT_EVENT: async (_payload, { jobId }) => {
          await suppress(refusing, email);
          // Another task claims the job again while this try runs: its attempt moves on.
          await getPrisma().backgroundJob.update({ where: { id: jobId }, data: { attempts: { increment: 1 } } });
          return DISCARD_BACKGROUND_JOB;
        },
      }),
      abandonedRuns: { failRunsOfJob: async () => 0 },
    });

    await unitOfWork(refusing, () => queue.enqueueAll([asTestLaidJob(() => releaseSportEventJob(queue, sportEventId))]), JOB_UNIT_OF_WORK);
    await runner.drain();

    expect(await suppressed(email)).toBe(false);
    expect(callsLogging(logger.warn, 'backgroundJobs.claimLost')).toHaveLength(1);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
  });
});

/** The handler writes through the same refusing client the API hands repositories. */
function getAppPrismaRefusing(): PrismaClient {
  return refusing;
}

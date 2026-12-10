/**
 * The unit of work (#3005): every write route and every job commits its writes together or not
 * at all, a GET runs with no transaction and may not write, and what leaves the process waits for
 * the commit.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildTestFastify } from '../../support/test-fastify';
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus, BackgroundJobType, EmailSuppressionReason } from '@poolmaster/shared/domain';
import {
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import {
  afterCommit,
  inUnitOfWork,
  JOB_UNIT_OF_WORK,
  outsideUnitOfWork,
  unitOfWork,
  unitOfWorkClient,
} from '../../../packages/core-api/src/core/unit-of-work';
import { unitOfWorkRoutes } from '../../../packages/core-api/src/plugins/unit-of-work';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { releaseSportEventJob } from '../../../packages/core-api/src/modules/events/release-sport-event-job';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const DOMAIN = '@unit-of-work.integration.test';
let refusing: PrismaClient;

beforeAll(() => {
  refusing = unitOfWorkClient(getPrisma(), 'refuse');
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
  app.decorate('prisma', refusing);
  await app.register(unitOfWorkRoutes);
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

  it('refuses a write a GET handler makes, so nothing is written', async () => {
    const email = addressOf('get');
    let refused: unknown;
    const app = await appWithRoutes((routes) => {
      routes.get('/writes', async () => {
        try {
          await suppress(refusing, email);
        } catch (error) {
          refused = error;
          throw error;
        }
        return {};
      });
    });

    const response = await app.inject({ method: 'GET', url: '/writes' });

    expect(response.statusCode).toBe(500);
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

  it('refuses a write with no unit of work open', () => {
    expect(() => suppress(refusing, addressOf('outside'))).toThrow(/prisma\.emailSuppression\.create was called outside a unit of work/);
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

    await queue.enqueueAll([releaseSportEventJob(queue, sportEventId)]);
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

/** The handler writes through the same refusing client the API hands repositories. */
function getAppPrismaRefusing(): PrismaClient {
  return refusing;
}

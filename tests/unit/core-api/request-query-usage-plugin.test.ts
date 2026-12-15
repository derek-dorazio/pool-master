import { Writable } from 'node:stream';
import { type FastifyInstance } from 'fastify';
import { REQUEST_QUERY_BUDGET } from '../../../packages/core-api/src/core/request-query-usage';
import { requestQueryUsage } from '../../../packages/core-api/src/plugins/request-query-usage';
import { bareTestFastify, buildTestFastify } from '../../support/test-fastify';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { z } from 'zod';

// The per-request query budget plugin (#1244) after the request logging context, which it depends
// on: an over-budget request warns on the request's context logger, and an app without that
// plugin refuses to start (#3313).

const LogLineSchema = z.object({
  level: z.number(),
  action: z.string().optional(),
  data: z.object({ queryCount: z.number(), budget: z.number() }).optional(),
});
type LogLine = z.infer<typeof LogLineSchema>;

let app: FastifyInstance;
let lines: LogLine[];

beforeEach(async () => {
  lines = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(LogLineSchema.parse(JSON.parse(chunk.toString())));
      callback();
    },
  });
  app = buildTestFastify({ logger: { level: 'warn', stream } });
  await app.register(requestQueryUsage);
  app.get<{ Params: { count: string } }>('/queries/:count', (request) => {
    const { count } = request.params;
    for (let i = 0; i < Number(count); i += 1) {
      request.queryUsage?.record(1);
    }
    return { ok: true };
  });
  app.get('/uncounted', (request) => {
    request.queryUsage = undefined;
    return { ok: true };
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

const budgetWarnings = () => lines.filter((line) => line.action === 'request.queryBudget.exceeded');

describe('the request query budget plugin', () => {
  it('warns on the request\'s context logger, with the count and budget, when a request runs more queries than its budget', async () => {
    await app.inject({ method: 'GET', url: `/queries/${REQUEST_QUERY_BUDGET + 1}` });

    expect(budgetWarnings()).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ queryCount: REQUEST_QUERY_BUDGET + 1, budget: REQUEST_QUERY_BUDGET }) as unknown }),
    ]);
  });

  it('logs nothing for a request within its budget', async () => {
    await app.inject({ method: 'GET', url: `/queries/${REQUEST_QUERY_BUDGET}` });

    expect(budgetWarnings()).toEqual([]);
  });

  it('logs nothing and still answers when a request has no query count by the time it responds', async () => {
    const response = await app.inject({ method: 'GET', url: '/uncounted' });

    expect(response.statusCode).toBe(200);
    expect(budgetWarnings()).toEqual([]);
  });

  it('refuses to start, as does the auth guard, in an app that has not registered the request logging context first', async () => {
    for (const plugin of [requestQueryUsage, authGuard]) {
      const bare = bareTestFastify();
      void bare.register(plugin);

      await expect(bare.ready()).rejects.toThrow(/request-logging-context/);
    }
  });
});

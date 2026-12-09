import type { RouteOptions } from 'fastify';
import { idPathParametersPlugin } from '../../../packages/core-api/src/plugins/id-path-parameters';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { buildTestFastify } from '../../support/test-fastify';

// Every id in a route path is a UUID, checked before the route runs: the route hook types each
// `id` or `…Id` path parameter the route leaves bare, and leaves every other shape alone.

const UUID = { type: 'string', format: 'uuid' };

/** The params schema each route ends with once the hook has run, by its path. */
async function paramsAfterHook(routes: readonly { url: string; params?: unknown }[]): Promise<Record<string, unknown>> {
  const app = buildTestFastify();
  await app.register(idPathParametersPlugin);
  const seen: Record<string, unknown> = {};
  app.addHook('onRoute', (routeOptions: RouteOptions) => { seen[routeOptions.url] = routeOptions.schema?.params; });
  for (const { url, params } of routes) {
    app.get(url, { schema: params === undefined ? {} : { params } }, async () => ({ ok: true }));
  }
  await app.ready();
  await app.close();
  return seen;
}

describe('idPathParametersPlugin: the params schema', () => {
  test('a route with no params schema gets every path parameter, its ids typed UUID and the rest plain strings, in path order', async () => {
    const seen = await paramsAfterHook([{ url: '/leagues/:id/invite-link/:code/squads/:squadId' }]);
    expect(seen['/leagues/:id/invite-link/:code/squads/:squadId']).toEqual({
      type: 'object',
      properties: { id: UUID, code: { type: 'string' }, squadId: UUID },
      required: ['id', 'code', 'squadId'],
    });
  });

  test('a declared bare id is typed UUID and the other declared parameters keep their schema and order', async () => {
    const params = { type: 'object', required: ['year'], properties: { year: { type: 'integer' }, contestId: { type: 'string', description: 'The contest.' } } };
    const seen = await paramsAfterHook([{ url: '/contests/:contestId/years/:year', params }]);
    expect(seen['/contests/:contestId/years/:year']).toEqual({
      type: 'object',
      required: ['year', 'contestId'],
      properties: { year: { type: 'integer' }, contestId: { type: 'string', description: 'The contest.', format: 'uuid' } },
    });
  });

  test('a route with no id in its path, or whose ids all have a shape of their own, keeps its params schema as given', async () => {
    const own = { type: 'object', properties: { userId: { type: 'string', pattern: '^(me|x)$' }, id: UUID } };
    const seen = await paramsAfterHook([{ url: '/pages/:code/:year' }, { url: '/users/:userId/things/:id', params: own }]);
    expect([seen['/pages/:code/:year'], seen['/users/:userId/things/:id']]).toEqual([undefined, own]);
  });
});

describe('idPathParametersPlugin: requests', () => {
  test('a malformed id on a route that declares no params answers 400 FST_ERR_VALIDATION before the handler runs, and a UUID reaches it', async () => {
    const app = buildTestFastify();
    app.setErrorHandler(globalErrorHandler);
    await app.register(idPathParametersPlugin);
    const reached: string[] = [];
    app.get<{ Params: { thingId: string } }>('/things/:thingId', async (request) => { reached.push(request.params.thingId); return { ok: true }; });
    await app.ready();

    const malformed = await app.inject({ method: 'GET', url: '/things/undefined' });
    const id = '0b7e9a8e-2f7e-4c1b-9a51-6f3d2d4f8c11';
    const valid = await app.inject({ method: 'GET', url: `/things/${id}` });
    await app.close();

    expect({
      malformed: [malformed.statusCode, malformed.json<{ error: { code: string } }>().error.code],
      valid: valid.statusCode,
      reached,
    }).toEqual({ malformed: [400, 'FST_ERR_VALIDATION'], valid: 200, reached: [id] });
  });
});

import { zHealthResponse } from '../../../packages/contract/generated/hey-api/zod.gen';
import { healthPlugin } from '../../../packages/core-api/src/plugins/health';
import { expectMatchesSchema } from '../../support/expect-matches-schema';
import { buildTestFastify } from '../../support/test-fastify';

describe('GET /health', () => {
  const app = buildTestFastify();
  app.register(healthPlugin);

  it('answers ok for core-api, in its published HealthResponse shape', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(expectMatchesSchema(zHealthResponse, res.json())).toEqual({ status: 'ok', service: 'core-api' });
  });
});

import { healthPlugin } from '../../../packages/core-api/src/plugins/health';
import { buildTestFastify } from '../../support/test-fastify';

describe('GET /health', () => {
  const app = buildTestFastify();
  app.register(healthPlugin);

  it('answers ok for core-api', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'core-api' });
  });
});

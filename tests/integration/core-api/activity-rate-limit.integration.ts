/**
 * Activity's Run again queues a job, so it keeps a tighter limit than the root admin routes' own
 * (root-admin-rate-limit.integration.ts): 429 ROOT_ADMIN_RATE_LIMITED past it.
 */
import { ErrorEnvelopeSchema } from '@poolmaster/shared/dto';
import { ACTIVITY_RETRIES_PER_MINUTE } from '../../../packages/core-api/src/modules/activity/routes';
import { createTestUser, getApp, withoutJsonBodyHeaders, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('Activity Run again rate limit', () => {
  it('answers every Run again up to the minute\'s write limit, then 429 ROOT_ADMIN_RATE_LIMITED', async () => {
    const app = getApp();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    // An unknown job answers 404, which still counts toward the limit.
    const retry = () => app.inject({
      method: 'POST', url: '/api/v1/activity/jobs/00000000-0000-4000-8000-000000000000/retry', headers: withoutJsonBodyHeaders(rootAdmin.headers), remoteAddress: '10.0.0.9',
    });

    for (let index = 0; index < ACTIVITY_RETRIES_PER_MINUTE; index += 1) {
      const res = await retry();
      expect(res.statusCode).toBe(404);
    }

    const over = await retry();
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'ROOT_ADMIN_RATE_LIMITED' } });
  });
});

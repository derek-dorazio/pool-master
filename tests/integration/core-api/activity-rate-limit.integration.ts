/**
 * The root admin's Activity read is rate limited per address: a grid refreshing every few seconds
 * stays inside the limit, a script hammering the read gets 429 ACTIVITY_RATE_LIMITED. Run again is
 * a write and has its own, tighter limit.
 */
import { ActivityListResponseSchema, ErrorEnvelopeSchema } from '@poolmaster/shared/dto';
import { ACTIVITY_PER_MINUTE } from '../../../packages/core-api/src/modules/activity/routes';
import { createTestUser, getApp, withoutJsonBodyHeaders, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('Activity read rate limit', () => {
  it('answers every read up to the minute\'s limit, then 429 ACTIVITY_RATE_LIMITED for that address only', async () => {
    const app = getApp();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const read = (remoteAddress: string) => app.inject({ method: 'GET', url: '/api/v1/activity/', headers: rootAdmin.headers, remoteAddress });

    for (let index = 0; index < ACTIVITY_PER_MINUTE.reads; index += 1) {
      // A request at a time, as a grid makes them.
      const res = await read('10.0.0.7');
      expect(res.statusCode).toBe(200);
      ActivityListResponseSchema.parse(res.json());
    }

    const over = await read('10.0.0.7');
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'ACTIVITY_RATE_LIMITED' } });

    const otherAddress = await read('10.0.0.8');
    expect(otherAddress.statusCode).toBe(200);
  });
});

describe('Activity Run again rate limit', () => {
  it('answers every Run again up to the minute\'s write limit, then 429 ACTIVITY_RATE_LIMITED', async () => {
    const app = getApp();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    // An unknown job answers 404, which still counts toward the limit.
    const retry = () => app.inject({
      method: 'POST', url: '/api/v1/activity/jobs/00000000-0000-4000-8000-000000000000/retry', headers: withoutJsonBodyHeaders(rootAdmin.headers), remoteAddress: '10.0.0.9',
    });

    for (let index = 0; index < ACTIVITY_PER_MINUTE.retries; index += 1) {
      const res = await retry();
      expect(res.statusCode).toBe(404);
    }

    const over = await retry();
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'ACTIVITY_RATE_LIMITED' } });
  });
});

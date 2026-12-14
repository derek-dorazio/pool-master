/**
 * #3227 — every route is limited through the one request-limit plugin, by who may call it. On the
 * real app: one signed-in user over a route's limit is refused while another user behind the same
 * address is still answered, and a public route counts per address.
 */
import { ErrorEnvelopeSchema } from '@poolmaster/shared/dto';
import { AccessRole, REQUEST_LIMITS } from '../../../packages/core-api/src/plugins/route-access';
import { createTestUser, getApp, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('Request limit', () => {
  it('refuses one signed-in user past their limit on a route with 429 RATE_LIMITED and Retry-After, while another user at the same address is answered', async () => {
    const app = getApp();
    const heavy = await createTestUser();
    const neighbour = await createTestUser();
    const read = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/v1/leagues/', headers, remoteAddress: '10.9.2.1' });

    const limit = REQUEST_LIMITS[AccessRole.SIGNED_IN].perMinute;
    for (let index = 0; index < limit; index += 1) {
      expect((await read(heavy.headers)).statusCode).toBe(200);
    }

    const over = await read(heavy.headers);
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);

    expect((await read(neighbour.headers)).statusCode).toBe(200);
  });

  it('counts a public route per address: one address past the limit is refused while another is answered', async () => {
    const app = getApp();
    const version = (remoteAddress: string) => app.inject({ method: 'GET', url: '/api/v1/version', remoteAddress });

    const limit = REQUEST_LIMITS[AccessRole.PUBLIC].perMinute;
    for (let index = 0; index < limit; index += 1) {
      expect((await version('10.9.3.1')).statusCode).toBe(200);
    }

    const over = await version('10.9.3.1');
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'RATE_LIMITED' } });

    expect((await version('10.9.3.2')).statusCode).toBe(200);
  });
});

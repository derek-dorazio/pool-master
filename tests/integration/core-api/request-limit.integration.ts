/**
 * #3227 — every route is limited through the one request-limit plugin, by who may call it. On the
 * real app, with each route-level profile set low through the system config (#4468): one signed-in
 * user over a route's limit is refused while another user behind the same address is still
 * answered, and a route without a session counts per address. The profiles that count tries at a
 * credential are refused by their services, in the sign-in, password reset and undo tests.
 */
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { BALLDONTLIE_WEBHOOK_PAYLOADS as PAYLOADS, signedBalldontlieDelivery } from '../../support/balldontlie-webhooks';
import { createTestUser, getApp, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';

const LIMITS = { machine: 6, open: 5, member: 4, guarded: 3, perAddress: 2, sensitive: 2, mailTrigger: 1 };

beforeAll(() => setupIntegrationTests({
  SYSTEM_CONFIG_REQUEST_LIMITS_MACHINE_PER_MINUTE: String(LIMITS.machine),
  SYSTEM_CONFIG_REQUEST_LIMITS_OPEN_PER_MINUTE: String(LIMITS.open),
  SYSTEM_CONFIG_REQUEST_LIMITS_MEMBER_PER_MINUTE: String(LIMITS.member),
  SYSTEM_CONFIG_REQUEST_LIMITS_GUARDED_PER_MINUTE: String(LIMITS.guarded),
  SYSTEM_CONFIG_REQUEST_LIMITS_PER_ADDRESS_PER_MINUTE: String(LIMITS.perAddress),
  SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: String(LIMITS.sensitive),
  SYSTEM_CONFIG_REQUEST_LIMITS_MAIL_TRIGGER_PER_MINUTE: String(LIMITS.mailTrigger),
}));
afterAll(() => teardownIntegrationTests());

type Answer = { statusCode: number; headers: Record<string, unknown>; json: () => unknown };

/** Sends `limit` requests, none refused, and then one more, which is. */
async function expectRefusedPast(limit: number, send: () => PromiseLike<Answer>): Promise<void> {
  for (let index = 0; index < limit; index += 1) {
    expect((await send()).statusCode).not.toBe(429);
  }
  const over = await send();
  expect(over.statusCode).toBe(429);
  expect(zErrorEnvelope.parse(over.json())).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
}

describe('Request limit', () => {
  it('refuses one signed-in user past the member limit on a route with 429 RATE_LIMITED and Retry-After, while another user at the same address is answered', async () => {
    const app = getApp();
    const heavy = await createTestUser();
    const neighbour = await createTestUser();
    const read = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/v1/leagues/', headers, remoteAddress: '10.9.2.1' });

    await expectRefusedPast(LIMITS.member, () => read(heavy.headers));

    expect((await read(neighbour.headers)).statusCode).toBe(200);
  });

  it('counts a public route per address on the open limit: one address past it is refused while another is answered', async () => {
    const app = getApp();
    const version = (remoteAddress: string) => app.inject({ method: 'GET', url: '/api/v1/version', remoteAddress });

    await expectRefusedPast(LIMITS.open, () => version('10.9.3.1'));

    expect((await version('10.9.3.2')).statusCode).toBe(200);
  });

  it('refuses a signed provider delivery past the machine limit on the webhook route', async () => {
    // An unsigned delivery is refused before it is counted, so the limit is met with signed ones.
    const delivery = signedBalldontlieDelivery(PAYLOADS.nflTouchdown);
    await expectRefusedPast(LIMITS.machine, () => getApp().inject({ method: 'POST', url: '/api/v1/provider-webhooks/balldontlie', ...delivery, remoteAddress: '10.9.4.1' }));
  });

  it('refuses an invite holder past the guarded limit on an invite code\'s route', async () => {
    await expectRefusedPast(LIMITS.guarded, () => getApp().inject({ method: 'GET', url: '/api/v1/invitations/no-such-code', remoteAddress: '10.9.5.1' }));
  });

  it('refuses a root admin past the sensitive limit on a route that names it', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectRefusedPast(LIMITS.sensitive, () => getApp().inject({
      method: 'POST', url: '/api/v1/activity/jobs/00000000-0000-4000-8000-000000000000/close', headers: withoutJsonBodyHeaders(rootAdmin.headers), remoteAddress: '10.9.6.1',
    }));
  });
});

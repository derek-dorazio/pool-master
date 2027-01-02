import { ProviderCode } from '@poolmaster/shared/domain';
import { Credential } from '../../../packages/core-api/src/core/config';
import { providerWebhooksModule } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-routes';
import { ProviderWebhookSwitch } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { buildTestFastify } from '../../support/test-fastify';
import { BALLDONTLIE_WEBHOOK_PAYLOADS as PAYLOADS, signedBalldontlieDelivery, TEST_BALLDONTLIE_WEBHOOK_SECRET } from '../../support/balldontlie-webhooks';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { TEST_JWT_CREDENTIAL, TEST_TUNING } from '../../support/system-config';

// What a delivery costs before it is refused (#4620): the accepted paths are the integration suite's.

async function buildApp(secret: string | null) {
  const findByCode = jest.fn(() => Promise.resolve(null));
  const receive = jest.fn();
  const app = buildTestFastify();
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  await app.register(providerWebhooksModule, {
    notifications: { receive },
    jobs: { enqueueAll: jest.fn() },
    webhooks: new ProviderWebhookSwitch(providerRowsReading([]), { [ProviderCode.BALLDONTLIE]: secret === null ? null : new Credential(secret) }),
    providers: { findByCode },
    now: () => new Date(),
    bodyLimitBytes: TEST_TUNING.bodyBytes.small,
  });
  await app.ready();
  return { app, findByCode, receive };
}

describe('BALLDONTLIE webhook deliveries', () => {
  it.each([
    ['with no secret set, without reading the provider\'s row', null, 0],
    ['with a secret set and no provider row, after the one read', TEST_BALLDONTLIE_WEBHOOK_SECRET, 1],
  ])('refuses a delivery with 403 PROVIDER_WEBHOOK_UNVERIFIED %s', async (_case, secret, reads) => {
    const { app, findByCode, receive } = await buildApp(secret);

    const response = await app.inject({ method: 'POST', url: '/balldontlie', ...signedBalldontlieDelivery(PAYLOADS.nflTouchdown) });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'PROVIDER_WEBHOOK_UNVERIFIED' } });
    expect(findByCode).toHaveBeenCalledTimes(reads);
    expect(receive).not.toHaveBeenCalled();
    await app.close();
  });
});

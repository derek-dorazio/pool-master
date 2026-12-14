/**
 * Three route files log through the request's own logger when no request logging context has
 * been set. Each is registered here on an app without that plugin, and still answers.
 */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ErrorEnvelope, LeaguePlanListResponse } from '@poolmaster/shared/dto';
import { globalErrorHandler } from '../../../packages/core-api/src/core/error-handler';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { plansModule } from '../../../packages/core-api/src/modules/plans/routes';
import { BILLING_SETTINGS } from '../../../packages/core-api/src/modules/billing/billing-settings';
import { providerWebhooksModule } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-routes';
import { emailEventsModule } from '../../../packages/core-api/src/modules/email/email-events-routes';
import { EmailDeliveryEvents } from '../../../packages/core-api/src/modules/email/email-delivery-events';
import { SnsMessageVerifier } from '../../../packages/core-api/src/modules/email/sns-message-verifier';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { stubInstance } from '../../support/stub-instance';
import { buildTestFastify } from '../../support/test-fastify';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const WEBHOOK_SECRET = 'test-endpoint-secret';
process.env.JWT_SECRET = 'poolmaster-dev-secret-change-in-production';

async function appWith(register: (app: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = buildTestFastify();
  app.setErrorHandler(globalErrorHandler);
  await app.register(authGuard);
  register(app);
  await app.ready();
  return app;
}

function webhooksApp(activeSecret: string | undefined, receive = jest.fn()): Promise<FastifyInstance> {
  return appWith((app) => void app.register(providerWebhooksModule, {
    prefix: '/api/v1/provider-webhooks',
    notifications: { receive },
    webhooks: { activeSecret: () => activeSecret },
    providerSettings: { enabledLeagues: () => [] },
    now: () => NOW,
  }));
}

describe('routes on an app with no request logging context', () => {
  it('lists the league plans with the payments settings\' prices', async () => {
    const billing = BILLING_SETTINGS.defaults({});
    const app = await appWith((scope) => void scope.register(plansModule, { prefix: '/api/v1/plans', planEntitlements: platinumEntitlements(), readBillingConfig: () => billing }));

    const listed = await app.inject({ method: 'GET', url: '/api/v1/plans' });

    expect(listed.statusCode).toBe(200);
    expect(listed.json<LeaguePlanListResponse>()).toMatchObject({ paymentsEnabled: billing.paymentsEnabled, expansionPrices: billing.expansionPrices });
    await app.close();
  });

  it('refuses a BALLDONTLIE delivery with 403 PROVIDER_WEBHOOK_UNVERIFIED while the provider has no active secret', async () => {
    const receive = jest.fn();
    const app = await webhooksApp(undefined, receive);

    const refused = await app.inject({ method: 'POST', url: '/api/v1/provider-webhooks/balldontlie', headers: { 'content-type': 'application/json' }, payload: '{"event_type":"x"}' });

    expect([refused.statusCode, refused.json<ErrorEnvelope>().error.code]).toEqual([403, 'PROVIDER_WEBHOOK_UNVERIFIED']);
    expect(receive).not.toHaveBeenCalled();
    await app.close();
  });

  it('acknowledges a signed BALLDONTLIE notification of a type no enabled league acts on with 200, and passes nothing on', async () => {
    const receive = jest.fn();
    const app = await webhooksApp(WEBHOOK_SECRET, receive);
    const body = '{"event_type":"a.type.nothing.acts.on"}';
    const timestamp = String(Math.floor(NOW.getTime() / 1000));
    const signature = `v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex')}`;

    const acknowledged = await app.inject({
      method: 'POST',
      url: '/api/v1/provider-webhooks/balldontlie',
      headers: { 'content-type': 'application/json', 'x-bdl-webhook-timestamp': timestamp, 'x-bdl-webhook-signature': signature },
      payload: body,
    });

    expect([acknowledged.statusCode, acknowledged.json()]).toEqual([200, { success: true }]);
    expect(receive).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses an SNS message from another topic with 403 EMAIL_EVENT_UNVERIFIED, and records no delivery event', async () => {
    const record = jest.fn();
    const verify = jest.fn(() => Promise.resolve(true));
    const app = await appWith((scope) => void scope.register(emailEventsModule, {
      prefix: '/api/v1/email',
      deliveryEvents: stubInstance(EmailDeliveryEvents, { record }),
      verifier: stubInstance(SnsMessageVerifier, { verify }),
      topicArn: 'arn:aws:sns:us-east-1:000000000000:this-environment',
      confirmSubscription: () => Promise.resolve(),
    }));

    const refused = await app.inject({ method: 'POST', url: '/api/v1/email/ses-events', payload: { Type: 'Notification', TopicArn: 'arn:aws:sns:us-east-1:000000000000:another', Message: '{}' } });

    expect([refused.statusCode, refused.json<ErrorEnvelope>().error.code]).toEqual([403, 'EMAIL_EVENT_UNVERIFIED']);
    expect(record).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    await app.close();
  });
});

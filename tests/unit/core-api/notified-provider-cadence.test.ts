import { Credential } from '../../../packages/core-api/src/core/config';
import { ProviderCode, type ProviderSettings } from '@poolmaster/shared/domain';
import { notifiedProviderCadenceOf } from '../../../packages/core-api/src/modules/ingestion/notified-provider-cadence';
import { ProviderWebhookSwitch } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { providerRowsReading } from '../../support/provider-rows-reading';

async function cadenceFor(provider: ProviderSettings, secret: string | undefined) {
  const webhooks = new ProviderWebhookSwitch(providerRowsReading([provider]), secret === undefined ? {} : { [ProviderCode.BALLDONTLIE]: new Credential(secret) });
  return notifiedProviderCadenceOf(webhooks);
}

describe('the live-score pace for providers that send webhook notifications (#1499, #1997)', () => {
  it('sets no cadence while the provider\'s webhook secret is not set, so every event keeps the admin\'s interval', async () => {
    expect(await cadenceFor(balldontlieTestProvider(), undefined)).toEqual(new Map());
  });

  it('sets no cadence while the provider\'s webhooks are switched off on its row, even with the secret set', async () => {
    expect(await cadenceFor(balldontlieTestProvider({ webhooksEnabled: false }), 'whsec_x')).toEqual(new Map());
    expect(await cadenceFor(balldontlieTestProvider({ isEnabled: false }), 'whsec_x')).toEqual(new Map());
  });

  it('paces a provider from its own row once its webhooks are on: its safety-net poll and its round poll', async () => {
    expect(await cadenceFor(balldontlieTestProvider({}, { webhookPollMinutes: 10, webhookRoundPollMinutes: 3 }), 'whsec_x')).toEqual(new Map([[ProviderCode.BALLDONTLIE, {
      pollIntervalMs: 10 * 60_000,
      roundPollIntervalMs: 3 * 60_000,
    }]]));
  });

  it('paces from the row as it is read at each tick, so a poll changed on another server is used at the next tick (#3383)', async () => {
    let row = balldontlieTestProvider({}, { webhookPollMinutes: 10 });
    const webhooks = new ProviderWebhookSwitch({ findAll: () => Promise.resolve([row]), findEnabled: () => Promise.resolve([row]) }, { [ProviderCode.BALLDONTLIE]: new Credential('whsec_x') });
    expect((await notifiedProviderCadenceOf(webhooks)).get(ProviderCode.BALLDONTLIE)?.pollIntervalMs).toBe(10 * 60_000);

    row = balldontlieTestProvider({}, { webhookPollMinutes: 4 });

    expect((await notifiedProviderCadenceOf(webhooks)).get(ProviderCode.BALLDONTLIE)?.pollIntervalMs).toBe(4 * 60_000);
  });
});

describe('the live-score pace of a provider with no connection', () => {
  it('paces no provider the API never calls, since it has no poll intervals to pace by', async () => {
    const pushed = { ...balldontlieTestProvider(), connection: null };

    expect(await notifiedProviderCadenceOf({ onProviders: () => Promise.resolve([pushed]) })).toEqual(new Map());
  });
});

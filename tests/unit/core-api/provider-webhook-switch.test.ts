/**
 * Whether a provider's webhooks are on (#1997): its row enabled with webhooks switched on, and its
 * signing secret set here. The rows are read for each question, never held (#3383).
 */
import { Credential } from '../../../packages/core-api/src/core/config';
import { expect } from '@jest/globals';
import { ProviderCode, type ProviderSettings } from '@poolmaster/shared/domain';
import { ProviderWebhookSwitch } from '../../../packages/core-api/src/modules/ingestion/provider-webhook-switch';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { providerRowsReading } from '../../support/provider-rows-reading';

function switchFor(provider: ProviderSettings, secret?: string) {
  return new ProviderWebhookSwitch(providerRowsReading([provider]), secret === undefined ? {} : { [ProviderCode.BALLDONTLIE]: new Credential(secret) });
}

const codesOn = async (webhooks: ProviderWebhookSwitch) => (await webhooks.onProviders()).map(({ code }) => code);

describe('ProviderWebhookSwitch', () => {
  it('is on only while the row is enabled, its webhooks switched on and its secret set', async () => {
    const on = balldontlieTestProvider();
    expect(await codesOn(switchFor(on, 'whsec'))).toEqual([ProviderCode.BALLDONTLIE]);
    expect(switchFor(on, 'whsec').activeSecret(on)?.reveal()).toBe('whsec');
    expect(await codesOn(switchFor(on))).toEqual([]);
    const switchedOff = balldontlieTestProvider({ webhooksEnabled: false });
    expect(switchFor(switchedOff, 'whsec').activeSecret(switchedOff)).toBeNull();
    expect(await codesOn(switchFor(balldontlieTestProvider({ isEnabled: false }), 'whsec'))).toEqual([]);
  });

  it('answers no secret for a provider with no row', () => {
    expect(switchFor(balldontlieTestProvider(), 'whsec').activeSecret(null)).toBeNull();
  });

  it('answers from the rows as they are read each time, so webhooks switched on by another server are on at the next question (#3383)', async () => {
    let row = balldontlieTestProvider({ webhooksEnabled: false });
    const webhooks = new ProviderWebhookSwitch({ findAll: () => Promise.resolve([row]), findEnabled: () => Promise.resolve([row]) }, { [ProviderCode.BALLDONTLIE]: new Credential('whsec') });
    expect(await codesOn(webhooks)).toEqual([]);

    row = balldontlieTestProvider();

    expect(await codesOn(webhooks)).toEqual([ProviderCode.BALLDONTLIE]);
  });

  it('logs an error for a provider whose webhooks are switched on without its secret, and nothing once it is set', async () => {
    const logger = fakeLogger();
    await switchFor(balldontlieTestProvider()).warnFlagsWithoutSecret(logger);
    await switchFor(balldontlieTestProvider(), 'whsec').warnFlagsWithoutSecret(logger);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.providerWebhooks.secretMissing', providerCode: ProviderCode.BALLDONTLIE }), expect.any(String));
  });
});

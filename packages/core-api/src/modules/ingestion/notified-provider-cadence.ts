/**
 * The sync tick's scores pace for providers that send webhook notifications (#1499), from their
 * Provider rows (#1997): a provider counts as sending them while its webhooks are on (switched on
 * and its signing secret set). Before then nothing arrives, so its events keep polling at the
 * admin's interval. Each poll interval and each league's quiet window is a row value, edited on
 * the Providers page. Each league's own pace is read with the league (#3384).
 */

import { ProviderCode } from '@poolmaster/shared/domain';
import type { NotifiedProviderCadence } from './sync-tick';
import type { ProviderSettingsStore } from './provider-settings-store';
import type { ProviderWebhookSwitch } from './provider-webhook-switch';

/**
 * The cadence for the providers whose webhooks are on, or undefined when none is. Only
 * BALLDONTLIE sends webhooks, so its row sets the pace.
 */
export function notifiedProviderCadenceOf(
  store: Pick<ProviderSettingsStore, 'byCode'>,
  webhooks: Pick<ProviderWebhookSwitch, 'onProviderIds'>,
): NotifiedProviderCadence | undefined {
  const providerIds = webhooks.onProviderIds();
  const provider = store.byCode(ProviderCode.BALLDONTLIE);
  // Webhooks are on only for a provider with a connection (a CHECK on its row), whose pace this is.
  if (providerIds.length === 0 || provider === undefined || provider.connection === null) return undefined;
  return {
    providerIds,
    pollIntervalMs: provider.connection.webhookPollMinutes * 60_000,
    roundPollIntervalMs: provider.connection.webhookRoundPollMinutes * 60_000,
  };
}

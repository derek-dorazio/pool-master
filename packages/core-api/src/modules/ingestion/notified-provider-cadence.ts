/**
 * The sync tick's scores pace for providers that send webhook notifications (#1499), from their
 * Provider rows (#1997): a provider counts as sending them while its webhooks are on (switched on
 * and its signing secret set). Before then nothing arrives, so its events keep polling at the
 * admin's interval. Each provider's poll intervals and each league's quiet window are row values,
 * edited on the Providers page. Each league's own pace is read with the league (#3384).
 */

import { providerSourceIdOf } from '@poolmaster/shared/domain';
import type { NotifiedProviderCadence, NotifiedProviderPace } from './sync-tick';
import type { ProviderWebhookSwitch } from './provider-webhook-switch';

/**
 * Each provider whose webhooks are on, by the id its feeds carry, paced by its own row as read
 * now (#3383); empty when none is.
 */
export async function notifiedProviderCadenceOf(
  webhooks: Pick<ProviderWebhookSwitch, 'onProviders'>,
): Promise<NotifiedProviderCadence> {
  const on = await webhooks.onProviders();
  return new Map(on.flatMap(({ code, connection }): Array<[string, NotifiedProviderPace]> => {
    // Webhooks are on only for a provider with a connection (a CHECK on its row), whose pace this is.
    if (connection === null) return [];
    return [[providerSourceIdOf(code), {
      pollIntervalMs: connection.webhookPollMinutes * 60_000,
      roundPollIntervalMs: connection.webhookRoundPollMinutes * 60_000,
    }]];
  }));
}

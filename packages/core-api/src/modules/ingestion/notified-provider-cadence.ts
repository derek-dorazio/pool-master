/**
 * The sync tick's scores pace for providers that send webhook notifications (#1499), from their
 * Provider rows (#1997): a provider counts as sending them while its webhooks are on (switched on
 * and its signing secret set). Before then nothing arrives, so its events keep polling at the
 * admin's interval. Each poll interval and each league's quiet window is a row value, edited on
 * the Providers page.
 */

import { ProviderCode, ProviderWebhookEventSet, type ProviderLoadExpectation } from '@poolmaster/shared/domain';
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

/**
 * Each provider league's quiet window (`quietAfterMinutes`), by its row's id: how long one of its
 * events may be in play with nothing from its provider. Each league has its own, not one window:
 * a quarter of football and a golf round's wait for its first finisher differ by hours. A league
 * no Provider row has gives zero, which says never.
 */
export function providerLeagueQuietAfterMs(store: Pick<ProviderSettingsStore, 'findLeague'>): (providerLeagueId: string) => number {
  return (providerLeagueId) => (store.findLeague(providerLeagueId)?.league.quietAfterMinutes ?? 0) * 60_000;
}

/**
 * How long one game of each provider league, by its row's id, usually takes, in minutes (#2013):
 * its row's `typicalGameMinutes`; undefined for a league no Provider row has.
 */
export function providerLeagueTypicalGameMinutes(store: Pick<ProviderSettingsStore, 'findLeague'>): (providerLeagueId: string) => number | undefined {
  return (providerLeagueId) => store.findLeague(providerLeagueId)?.league.typicalGameMinutes;
}

/**
 * The expected gaps between each provider league's loads, by its row's id (#3282): its row's
 * `loadExpectations`; none for a league no Provider row has.
 */
export function providerLeagueLoadExpectations(store: Pick<ProviderSettingsStore, 'findLeague'>): (providerLeagueId: string) => readonly ProviderLoadExpectation[] {
  return (providerLeagueId) => store.findLeague(providerLeagueId)?.league.loadExpectations ?? [];
}

/**
 * Whether each provider league, by its row's id, subscribes to webhook events: false for a league
 * whose set is NONE (a feed with no notifications, #2045), and for a league no Provider row has.
 */
export function providerLeagueSendsNotifications(store: Pick<ProviderSettingsStore, 'findLeague'>): (providerLeagueId: string) => boolean {
  return (providerLeagueId) => {
    const set = store.findLeague(providerLeagueId)?.league.webhookEventSet;
    return set !== undefined && set !== ProviderWebhookEventSet.NONE;
  };
}

/**
 * How long after a contest picking players settles each provider league's box scores are still
 * read, in hours (#2026): its row's `statCorrectionHours`; undefined for a league no Provider row has.
 */
export function providerLeagueStatCorrectionHours(store: Pick<ProviderSettingsStore, 'findLeague'>): (providerLeagueId: string) => number | undefined {
  return (providerLeagueId) => store.findLeague(providerLeagueId)?.league.statCorrectionHours;
}

/**
 * A sport league's sync provider as a narrow read needs it (#1997): the id its selected provider
 * mapping's provider gives its events and that provider's name, or null when the league is not synced.
 * The read joins the mapping's provider league and its provider (#3366), so a provider league added
 * after the task started reads the same as one a migration added.
 */
import type { Prisma } from '@prisma/client';
import { providerSourceIdOf, type ProviderConnection, type ProviderLeagueWithProvider, type SportLeagueFeedMapping, type SportLeagueProviderMapping } from '@poolmaster/shared/domain';

/** A sport league's selected provider mapping with its provider league and that league's provider. */
export const SELECTED_MAPPING_SELECT = {
  id: true,
  providerLeagueId: true,
  providerLeague: {
    select: { id: true, code: true, name: true, statCorrectionHours: true, provider: { select: { id: true, code: true, name: true, isEnabled: true, hasPlayerStats: true, syncStart: true } } },
  },
} satisfies Prisma.SportLeagueProviderMappingSelect;

export type SelectedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof SELECTED_MAPPING_SELECT }>;

/** A sport league's selected provider mapping as the domain reads it; null when the league is not synced. */
export function toSelectedProviderMapping(mapping: SelectedMappingRow | null): SportLeagueProviderMapping | null {
  if (mapping === null) return null;
  const { providerLeague: league } = mapping;
  return {
    id: mapping.id,
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: league.provider.code,
    providerName: league.provider.name,
    providerRowId: league.provider.id,
    providerIsEnabled: league.provider.isEnabled,
    providerSyncStart: league.provider.syncStart,
    providerHasPlayerStats: league.provider.hasPlayerStats,
    providerId: providerSourceIdOf(league.provider.code),
  };
}

/**
 * A provider league with its provider, whole (#3383): what a read that will call the provider
 * joins, so the call works for the rows as they are now and nothing is held between two reads.
 * Two statements beside the read's own: the league's sport and its provider.
 */
export const PROVIDER_LEAGUE_WITH_PROVIDER_SELECT = {
  id: true,
  providerId: true,
  code: true,
  name: true,
  sport: { select: { sport: true } },
  webhookEventSet: true,
  quietAfterMinutes: true,
  typicalGameMinutes: true,
  statCorrectionHours: true,
  isEnabled: true,
  provider: {
    select: {
      id: true, code: true, name: true, syncStart: true, baseUrl: true, requestsPerMinute: true, webhookPollMinutes: true,
      webhookRoundPollMinutes: true, webhooksEnabled: true, hasPlayerStats: true, namesOurKeys: true, isEnabled: true,
    },
  },
} satisfies Prisma.ProviderLeagueSelect;

type ProviderLeagueWithProviderRow = Prisma.ProviderLeagueGetPayload<{ select: typeof PROVIDER_LEAGUE_WITH_PROVIDER_SELECT }>;

/** A Provider row's four connection columns. */
type ProviderConnectionColumns = { [K in keyof ProviderConnection]: ProviderConnection[K] | null };

/**
 * A Provider row's connection: its four columns are all set or all null (a CHECK holds the group
 * whole), so one of them null means the provider has none. The one place a row's columns become
 * its connection.
 */
export function providerConnectionOf({ baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes }: ProviderConnectionColumns): ProviderConnection | null {
  if (baseUrl === null || requestsPerMinute === null || webhookPollMinutes === null || webhookRoundPollMinutes === null) return null;
  return { baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes };
}

export function toProviderLeagueWithProvider(row: ProviderLeagueWithProviderRow): ProviderLeagueWithProvider {
  const { provider, sport, ...league } = row;
  const { baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes, ...columns } = provider;
  return {
    league: { ...league, sport: sport.sport },
    provider: { ...columns, connection: providerConnectionOf({ baseUrl, requestsPerMinute, webhookPollMinutes, webhookRoundPollMinutes }) },
  };
}

/** A provider mapping with its provider league and provider whole, for a read that will call the provider (#3383). */
export const FEED_MAPPING_SELECT = {
  id: true,
  providerLeagueId: true,
  providerLeague: { select: PROVIDER_LEAGUE_WITH_PROVIDER_SELECT },
} satisfies Prisma.SportLeagueProviderMappingSelect;

type FeedMappingRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof FEED_MAPPING_SELECT }>;

export function toFeedMapping(mapping: FeedMappingRow): SportLeagueFeedMapping {
  const providerLeague = toProviderLeagueWithProvider(mapping.providerLeague);
  const { provider, league } = providerLeague;
  return {
    id: mapping.id,
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: provider.code,
    providerName: provider.name,
    providerRowId: provider.id,
    providerIsEnabled: provider.isEnabled,
    providerSyncStart: provider.syncStart,
    providerHasPlayerStats: provider.hasPlayerStats,
    providerId: providerSourceIdOf(provider.code),
    providerLeague,
  };
}

/** Select (or include) it beside a sport league's other columns. */
export const SYNC_PROVIDER_SELECT = {
  selectedProviderMapping: { select: SELECTED_MAPPING_SELECT },
} satisfies Prisma.SportLeagueSelect & Prisma.SportLeagueInclude;

export type SyncProviderRow = Prisma.SportLeagueGetPayload<{ select: typeof SYNC_PROVIDER_SELECT }>;

/** The league's sync provider league with its provider; null when the league is not synced. */
function syncProviderLeagueOf(row: SyncProviderRow): SelectedMappingRow['providerLeague'] | null {
  return row.selectedProviderMapping?.providerLeague ?? null;
}

/** The provider id the league's synced events carry; null when the league is not synced. */
export function syncProviderIdOf(row: SyncProviderRow): string | null {
  const synced = syncProviderLeagueOf(row);
  return synced === null ? null : providerSourceIdOf(synced.provider.code);
}

/**
 * How long after a completed event its provider still corrects it, in hours (#2357): the league's
 * provider league's `statCorrectionHours`; null when the league is not synced.
 */
export function syncCorrectionHoursOf(row: SyncProviderRow): number | null {
  return syncProviderLeagueOf(row)?.statCorrectionHours ?? null;
}

/** That provider's name (#1999), so no reader looks it up by id; null when the league is not synced. */
export function syncProviderNameOf(row: SyncProviderRow): string | null {
  return syncProviderLeagueOf(row)?.provider.name ?? null;
}

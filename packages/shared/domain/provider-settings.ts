/**
 * A data provider's settings and its own leagues (#1997): one
 * Provider row per provider and one ProviderLeague row per league it serves, seeded by migration
 * and edited on the Providers page. Each environment's database holds its own values; the API key
 * and webhook secret stay in Secrets Manager.
 */
import { ProviderCode, ProviderSyncStart, type ProviderSyncKind, type ProviderWebhookEventSet, type Sport } from '@poolmaster/contract';

/**
 * Whether the app itself starts a provider's syncs (#3393): the clock (SCHEDULED) does, and with it
 * every sync the app queues on its own. A provider whose syncs start on load is synced only by its
 * loaded documents, a root admin's press or its own notifications.
 */
export function syncsOnSchedule(syncStart: ProviderSyncStart): boolean {
  return syncStart === ProviderSyncStart.SCHEDULED;
}

/** The ranges each provider setting is held to, in the API and the database alike. */
export const PROVIDER_REQUESTS_PER_MINUTE_RANGE = { min: 1, max: 6000 } as const;
export const PROVIDER_POLL_MINUTES_RANGE = { min: 1, max: 240 } as const;
export const PROVIDER_LEAGUE_MINUTES_RANGE = { min: 1, max: 1440 } as const;
export const PROVIDER_STAT_CORRECTION_HOURS_RANGE = { min: 1, max: 720 } as const;
/** The expected gap between a provider league's loads of a sync kind: a minute to thirty days. */
export const PROVIDER_LOAD_GAP_MINUTES_RANGE = { min: 1, max: 43_200 } as const;

/**
 * How long a provider league may go between loads of one sync kind while an event of a league
 * syncing from it is in play (#3282); past it PROVIDER_LOAD_OVERDUE is raised.
 */
export interface ProviderLoadExpectation {
  syncKind: ProviderSyncKind;
  expectedGapMinutes: number;
}

/** One of a provider's own leagues. */
export interface ProviderLeagueSettings {
  id: string;
  providerId: string;
  /** The provider's own code for the league (`nfl`), as its API names it. */
  code: string;
  /** The provider's own name for the league. */
  name: string;
  sport: Sport;
  webhookEventSet: ProviderWebhookEventSet;
  /** How long a game may go between two of its notifications in normal play, in minutes. */
  quietAfterMinutes: number;
  /** How long one of its games usually takes from its scheduled start, in minutes. */
  typicalGameMinutes: number;
  /** How long after a contest picking players settles its Games' box scores are still read, in hours. */
  statCorrectionHours: number;
  /** The expected gap between its loads, one per sync kind that has one, by sync kind (#3282). */
  loadExpectations: readonly ProviderLoadExpectation[];
  isEnabled: boolean;
  /**
   * Whether the provider lists the league's players, each with their team and position (#3878):
   * a roster sync from it can find players. Set by migration for a feed's leagues; true for a
   * league of a provider whose documents are loaded, which takes ROSTER documents.
   */
  listsPlayers: boolean;
  /** How many teams the league's weekly poll ranks (the AP Top 25: 25); null for a league that sends no poll (#2165). */
  pollRankCount: number | null;
}

/** One data provider, with its leagues by code. */
/**
 * A provider's connection (#3282): what the API calls it with. One group, present for a provider
 * the API calls over the network and absent for one it never calls, whose reads return loaded
 * documents.
 */
export interface ProviderConnection {
  baseUrl: string;
  /** The provider plan's request limit a minute. */
  requestsPerMinute: number;
  /** A notified event's safety-net poll while in play, in minutes. */
  webhookPollMinutes: number;
  /** A notified event played in rounds, polled this often while a round is under way, in minutes. */
  webhookRoundPollMinutes: number;
}

export interface ProviderSettings {
  id: string;
  code: ProviderCode;
  name: string;
  /** What starts its syncs: the tick's clock, or a loaded document. */
  syncStart: ProviderSyncStart;
  /** Null for a provider the API never calls. A SCHEDULED provider always has one. */
  connection: ProviderConnection | null;
  /** Whether its webhooks are taken: only while its signing secret is set too, and only with a connection. */
  webhooksEnabled: boolean;
  hasPlayerStats: boolean;
  /** Whether it names a league's slots, positions, conferences, divisions and seed groups by our own keys and codes (#3282). */
  namesOurKeys: boolean;
  isEnabled: boolean;
  leagues: ProviderLeagueSettings[];
}

/** A Provider row alone, without its leagues. */
export type ProviderRow = Omit<ProviderSettings, 'leagues'>;

/**
 * A Provider row as the sync findings and their repository name it (#3421): its row id with its
 * code. A bare string (a ProviderCode, any other id) is not one, nor is another row with an id, so
 * nothing but a Provider row can be passed where one is meant. `ProviderRow` is one.
 */
export interface ProviderRowRef {
  readonly id: string;
  readonly code: ProviderCode;
}

/** The Provider row a scope or mapping read names, by the row id and code it holds side by side. */
export function providerRowOf(holder: { readonly providerRowId: string; readonly providerCode: ProviderCode }): ProviderRowRef {
  return { id: holder.providerRowId, code: holder.providerCode };
}

/** A ProviderLeague row alone, without the load expectations its child rows hold. */
export type ProviderLeagueRow = Omit<ProviderLeagueSettings, 'loadExpectations'>;

/**
 * A provider league with its provider, as one read joins them (#3383): the rows a piece of work
 * reads with its own reads and hands to every provider call it makes. Nothing holds a copy between
 * two pieces of work, so an edit on the Providers page, or a row another task made, is what the
 * next read sees.
 */
export interface ProviderLeagueWithProvider {
  provider: ProviderRow;
  league: ProviderLeagueRow;
}

/** A provider the API calls: its settings with the connection present. */
export type ConnectedProviderSettings = ProviderSettings & { connection: ProviderConnection };

/** Whether the API calls this provider over the network. */
export function isConnectedProvider<P extends Pick<ProviderSettings, 'connection'>>(provider: P): provider is P & { connection: ProviderConnection } {
  return provider.connection !== null;
}

/**
 * What a root admin may change on a provider. `connection` changes fields of a connection the
 * provider has; a provider with none has none to change.
 */
export type ProviderSettingsEdit = Partial<Pick<ProviderSettings, 'webhooksEnabled' | 'hasPlayerStats' | 'isEnabled'>> & {
  connection?: Partial<ProviderConnection>;
};

/** What a root admin may change on one of a provider's leagues. */
/** A league a root admin adds to a provider whose leagues are not its feed's (#3282). */
export type ProviderLeagueSettingsCreate = Pick<ProviderLeagueSettings, 'code' | 'name' | 'sport' | 'quietAfterMinutes' | 'typicalGameMinutes' | 'statCorrectionHours'> & Partial<Pick<ProviderLeagueSettings, 'pollRankCount'>>;

/** `loadExpectations`, when given, replaces the league's expectations as one set. */
export type ProviderLeagueSettingsUpdate = Partial<Pick<ProviderLeagueSettings, 'quietAfterMinutes' | 'typicalGameMinutes' | 'statCorrectionHours' | 'loadExpectations' | 'isEnabled'>>;

/** A provider row made while the API runs (#3282): one the API never calls, with no league yet. */
export type ProviderSettingsCreate = Pick<ProviderSettings, 'code' | 'name' | 'syncStart' | 'namesOurKeys' | 'hasPlayerStats'>;

/**
 * The test data provider's row (#3282): made-up documents loaded to try the product out. Never
 * called, synced when a document is loaded, and naming a league's definitions by our own keys.
 * Made through the API only where the environment allows test data. Its plan has player stats:
 * a set states box scores as its real feed does, in BOX_SCORES documents (#3290).
 */
export const TEST_DATA_PROVIDER: ProviderSettingsCreate = {
  code: ProviderCode.TEST_DATA,
  name: 'Test data',
  syncStart: ProviderSyncStart.ON_LOAD,
  namesOurKeys: true,
  hasPlayerStats: true,
};

/** Whether the provider is the one of made-up test documents (#3282), which only an environment that allows test data may load. */
export function isTestDataProvider(provider: Pick<ProviderSettings, 'code'>): boolean {
  return provider.code === TEST_DATA_PROVIDER.code;
}

/** The most days before a Season starts that its league's syncs may go in season (#2259): a typo cannot keep every league in season all year. */
export const SEASON_LEAD_DAYS_MAX = 60;

/** The most days before a sport league's current Season ends that the next one may be asked for (#3303). */
export const NEXT_SEASON_LEAD_DAYS_MAX = 365;

import type { ProviderCode, ProviderLeagueSettings, ProviderRow, ProviderLeagueSettingsCreate, ProviderLeagueSettingsUpdate, ProviderSettings, ProviderSettingsCreate, ProviderSettingsEdit } from '../domain';

/** A provider league whole, load expectations included, with its provider's row. */
export interface ProviderLeagueSettingsWithProvider {
  provider: ProviderRow;
  league: ProviderLeagueSettings;
}

/** A league to add to a provider, with the row id of the sport it plays, which the sport catalog answers. */
export type ProviderLeagueRowCreate = Omit<ProviderLeagueSettingsCreate, 'sport'> & { sportId: string };

/** The Provider and ProviderLeague tables (#1997). */
export interface ProviderSettingsRepository {
  /**
   * Every provider with its leagues, by code, in one query.
   * Don't use for: the providers that run (`findEnabled`), or one provider (`findById`,
   * `findRowByCode`, `findByCode`).
   */
  findAll(): Promise<ProviderSettings[]>;
  /**
   * One provider's own settings, without its leagues; null when there is none.
   * Called by: `ProviderSettingsService`, to check a change to the provider or one of its leagues,
   * and `ParticipantService`, for the provider a root admin's mapping of a participant names.
   * Don't use for: a provider known by its code (`findRowByCode`), names alone (`findNames`), or the providers list (`findAll`).
   */
  findById(id: string): Promise<ProviderRow | null>;
  /**
   * The own settings of the provider with the code, without its leagues; null when the code has no row.
   * Called by: `ProviderDocumentService`, to say whether a load named an unknown provider or an
   * unknown league, and the start check that refuses a test data provider where none is allowed.
   * Don't use for: which of its leagues are read (`findByCode`), or a provider row known by id (`findById`).
   */
  findRowByCode(code: ProviderCode): Promise<ProviderRow | null>;
  /**
   * The provider with the code, with its leagues; null when the code has no row (#3383).
   * Called by: the webhook route, whose leagues say which notifications are acted on.
   * Don't use for: a provider without its leagues (`findRowByCode`, `findById`).
   */
  findByCode(code: ProviderCode): Promise<ProviderSettings | null>;
  /**
   * Every provider that is switched on, each with its leagues that are switched on, by code (#3383).
   * Don't use for: the root admin's list, which includes switched-off providers and leagues
   * (`findAll`).
   */
  findEnabled(): Promise<ProviderSettings[]>;
  /**
   * One provider league with its provider, switched on or off; null when there is none (#3383).
   * Don't use for: a provider league known by its codes (`findLeagueByCode`).
   */
  findLeagueById(providerLeagueId: string): Promise<ProviderLeagueSettingsWithProvider | null>;
  /**
   * The league of the provider with this code that has this code of its own, with its provider; null when there is none (#3383).
   * Don't use for: a provider league known by id (`findLeagueById`).
   */
  findLeagueByCode(providerCode: ProviderCode, providerLeagueCode: string): Promise<ProviderLeagueSettingsWithProvider | null>;
  /**
   * The provider with the code, made when there is none (#3282): enabled, with no connection, no
   * webhooks and no league, answered without its leagues. A code that already has a row answers that row as it stands, changing
   * nothing, so calling it again is safe.
   */
  createIfMissing(provider: ProviderSettingsCreate): Promise<ProviderRow>;
  /** Changes a provider's settings; 'NOT_FOUND' when there is none. */
  edit(id: string, edit: ProviderSettingsEdit): Promise<ProviderSettings | 'NOT_FOUND'>;
  /** Changes one of a provider's leagues; null when the provider has no such league. */
  updateLeague(providerId: string, leagueId: string, updates: ProviderLeagueSettingsUpdate): Promise<ProviderLeagueSettings | null>;
  /**
   * Adds a league to a provider (#3282): enabled, sending no webhook events and no playoff seeds.
   * 'CODE_TAKEN' when the provider already has a league with the code.
   */
  createLeague(providerId: string, league: ProviderLeagueRowCreate): Promise<ProviderLeagueSettings | 'CODE_TAKEN'>;
  /**
   * These providers' names, by Provider row id; an unknown id is left out. One read.
   * Called by: `ParticipantService`, for the providers that know a participant.
   * Don't use for: anything a provider is set to (`findById`).
   */
  findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** The Provider row id of each of these codes that has one, in one read. */
  findIdsByCodes(codes: readonly ProviderCode[]): Promise<Map<ProviderCode, string>>;
  /**
   * How many teams the weekly poll of each of these provider leagues ranks
   * (`ProviderLeague.pollRankCount`, #2165); a provider league that sends no poll, or that is not
   * there, is left out. One read however many.
   * Called by: `LeaguePollSizes` (a sport league's poll size, through the provider league its
   * events sync reads) and the provider switch gate (the poll size of the feed being switched to).
   * Don't use for: anything else of a provider league; its settings are `findLeagueById`.
   */
  findPollRankCounts(providerLeagueIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * How many hours after a game each of these provider leagues may still correct its stats
   * (`ProviderLeague.statCorrectionHours`), by id; one that is not there is left out. One read
   * however many, and no ids read nothing.
   * Called by: `SettleSeasons` (a championship year's settle date).
   * Returns: one number a provider league.
   * Don't use for: anything else of a provider league; its settings are `findLeagueById`.
   */
  findStatCorrectionHours(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
}

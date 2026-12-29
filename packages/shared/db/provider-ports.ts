import type { SportLeagueSyncProvider, ProviderCode, ProviderLeagueSettings, ProviderLeagueWithProvider, MappedProviderLeague, ProviderRow, ProviderLeagueSettingsCreate, ProviderLeagueSettingsUpdate, ProviderPlayoffSeeds, ProviderRowRef, ProviderSettings, ProviderSettingsCreate, ProviderSettingsEdit, ProviderSyncStart } from '../domain';

/** A provider league whole, load expectations included, with its provider's row. */
export interface ProviderLeagueSettingsWithProvider {
  provider: ProviderRow;
  league: ProviderLeagueSettings;
}

/** A league to add to a provider, with the row id of the sport it plays, which the sport catalog answers. */
export type ProviderLeagueRowCreate = Omit<ProviderLeagueSettingsCreate, 'sport'> & { sportId: string };

/** What a provider league can give a league's Clutch Card (#2030). */
export interface ProviderLeaguePlayerData {
  /** It lists its teams' players (#3878). */
  listsPlayers: boolean;
  /** Its provider sends player box scores. */
  hasPlayerStats: boolean;
}

/** Whether a provider league sends its playoff seeds, and its provider. */
export interface PlayoffSeedSource {
  playoffSeeds: ProviderPlayoffSeeds;
  provider: ProviderRowRef;
}

/** How long a provider league's final box score is waited for, and whose it is (`ProviderSettingsRepository.findBoxScoreWaits`). */
export interface BoxScoreWaitSettings {
  /** The Provider row (`providers.id`). */
  providerId: string;
  providerCode: ProviderCode;
  /** The provider league's `finalBoxScoreWaitMinutes`. */
  waitMinutes: number;
  /** What starts the provider's syncs (#3393): a box score read is asked for only when the clock does. */
  syncStart: ProviderSyncStart;
}

/**
 * What paces a synced league's syncs and findings (#3384): its selected provider league's own
 * settings (`ProviderLeagueSettings`) and its provider's (`ProviderSettings`), each a column of
 * those rows, never a default for a row the task has not seen.
 */
export type ProviderLeaguePace = Pick<ProviderLeagueSettings, 'isEnabled' | 'webhookEventSet' | 'quietAfterMinutes' | 'typicalGameMinutes' | 'statCorrectionHours' | 'loadExpectations'>
  & { provider: Pick<ProviderSettings, 'syncStart' | 'hasPlayerStats'> };

/** A mapped provider league, and what paces a league whose events it sends. */
export interface PacedProviderLeague {
  mapped: MappedProviderLeague;
  pace: ProviderLeaguePace;
}

/** A provider league as a league's Syncs card reads it (`ProviderSettingsRepository.findSyncsCardLeagues`). */
export interface SyncsCardProviderLeague extends MappedProviderLeague {
  syncProvider: SportLeagueSyncProvider;
  /** Whether its live scores follow its provider's webhook is asked of this and its secret set here. */
  syncProviderSwitch: Pick<ProviderSettings, 'code' | 'isEnabled' | 'webhooksEnabled'>;
}

/** A provider league's provider, and whether it names things by our own keys (`Provider.namesOurKeys`). */
export type ProviderOfLeague = Pick<ProviderRow, 'id' | 'code' | 'name' | 'namesOurKeys'>;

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
  /**
   * What each of these provider leagues can give the Clutch Card (#2030, #3878), by its id: whether
   * it lists players, and whether its provider sends player box scores. One read. Called by:
   * `ClutchCardOfferingReader` (sport catalog module).
   * Don't use for: any other setting of a provider league (`findLeagueById`).
   */
  findPlayerDataOfLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderLeaguePlayerData>>;
  /**
   * Each of these provider leagues as a sport league's mapping to it is read (#3994), by its id: its
   * code and name, and its provider's row, code, name and switches. One read, remembered for the request.
   * Called by: `SportLeagueSyncReader`; `SportLeaguePageReader`, for the provider each code and Season id is under.
   * Don't use for: a call to the provider (`findLeaguesToCall`); what paces a sync
   * (`findPacedLeagues`); the provider alone (`findProvidersOfLeagues`).
   */
  findMappedLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, MappedProviderLeague>>;
  /**
   * `findMappedLeagues`, each as a Syncs card names and edits it (#3282): how its provider's syncs
   * start, whose keys its documents use, the gap it expects between two loads of each kind, and
   * whether its provider is on with its webhooks (#3383). One read. Called by: `SportLeaguePageReader`.
   * Don't use for: which provider a league reads (`findMappedLeagues`); a sync's pace (`findPacedLeagues`).
   */
  findSyncsCardLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, SyncsCardProviderLeague>>;
  /**
   * `findMappedLeagues`, each with what paces its syncs and findings (#3384): its own settings and
   * the gap it expects between two loads of each kind. Called by: `SportLeagueSyncReader`, for the
   * sync tick's leagues.
   * Don't use for: anything but a synced league's pace (`findMappedLeagues`).
   */
  findPacedLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, PacedProviderLeague>>;
  /**
   * Each of these provider leagues with its provider, whole, by its id: what a call to the provider
   * works for (#3383). Called by: `SportLeagueSyncReader`, for a Season's schedule read;
   * `ProviderRemapRows`, for the provider leagues a re-map reads.
   * Don't use for: which provider a league reads (`findMappedLeagues`).
   */
  findLeaguesToCall(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderLeagueWithProvider>>;
  /**
   * The provider each of these provider leagues belongs to, by the provider league's id. One read.
   * Called by: `SportLeagueSyncReader`.
   * Don't use for: a setting of the provider league itself (`findMappedLeagues`).
   */
  findProvidersOfLeagues(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, ProviderOfLeague>>;
  /**
   * The id of a provider's league by its code there, with its Provider row's; null for no such
   * league. One read. Called by: `SportLeagueSyncReader`, for a notification naming no known Game.
   * Don't use for: its settings (`findLeagueByCode`).
   */
  findLeagueRef(providerCode: ProviderCode, providerLeagueCode: string): Promise<{ id: string; providerId: string } | null>;
  /**
   * Whether a provider league sends its playoff seeds, and the provider that sends them (10h.2c.4);
   * null when there is no such league. One read. Called by: `SeasonSlotSeatsReader`.
   * Don't use for: any other setting of a provider league (`findLeagueById`).
   */
  findPlayoffSeedSource(providerLeagueId: string): Promise<PlayoffSeedSource | null>;
  /**
   * Holds the row of the provider league's provider `FOR SHARE` in the caller's unit of work, while a
   * sync change reads its player stats flag (#3536). Called by: `ClutchCardOfferingReader`.
   * Don't use for: a change of the flag (`holdForStatsEdit`).
   */
  holdProviderOfLeague(providerLeagueId: string): Promise<void>;
  /**
   * Holds the provider's row `FOR NO KEY UPDATE` in the caller's unit of work, while its player stats
   * are turned off (#3536). Called by: `ClutchCardOfferingReader`.
   * Don't use for: a read of the flag (`holdProviderOfLeague`).
   */
  holdForStatsEdit(providerId: string): Promise<void>;
  /**
   * How long each of these provider leagues' final box scores are waited for, and the provider that
   * sends them, by provider league id; one that is not there is left out. One read however many,
   * and no ids read nothing.
   * Called by: `FinalBoxScoreWait` (when a final Game's box score is overdue, and which provider to
   * ask or name).
   * Don't use for: a provider league's other settings (`findLeagueById`).
   */
  findBoxScoreWaits(providerLeagueIds: readonly string[]): Promise<ReadonlyMap<string, BoxScoreWaitSettings>>;
}

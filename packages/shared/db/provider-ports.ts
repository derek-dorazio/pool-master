import type { ProviderCode, ProviderLeagueSettings, ProviderLeagueSettingsCreate, ProviderLeagueSettingsUpdate, ProviderSettings, ProviderSettingsCreate, ProviderSettingsUpdate } from '../domain';

/** The Provider and ProviderLeague tables (#1997). */
export interface ProviderSettingsRepository {
  /** Every provider with its leagues, by code, in one query. */
  findAll(): Promise<ProviderSettings[]>;
  /** One provider with its leagues; null when there is none. */
  findById(id: string): Promise<ProviderSettings | null>;
  /** The provider with the code, with its leagues, as its row stands now; null when there is none. */
  findByCode(code: ProviderCode): Promise<ProviderSettings | null>;
  /** The enabled providers, each with only its enabled leagues, by code, in one query. */
  findEnabled(): Promise<ProviderSettings[]>;
  /**
   * The provider with the code, made when there is none (#3282): enabled, with no connection, no
   * webhooks and no league. A code that already has a row answers that row as it stands, changing
   * nothing, so calling it again is safe.
   */
  createIfMissing(provider: ProviderSettingsCreate): Promise<ProviderSettings>;
  /** Changes a provider's settings; 'NOT_FOUND' when there is none. */
  update(id: string, updates: ProviderSettingsUpdate): Promise<ProviderSettings | 'NOT_FOUND'>;
  /** Changes one of a provider's leagues; null when the provider has no such league. */
  updateLeague(providerId: string, leagueId: string, updates: ProviderLeagueSettingsUpdate): Promise<ProviderLeagueSettings | null>;
  /**
   * Adds a league to a provider (#3282): enabled, sending no webhook events and no playoff seeds.
   * 'CODE_TAKEN' when the provider already has a league with the code.
   */
  createLeague(providerId: string, league: ProviderLeagueSettingsCreate): Promise<ProviderLeagueSettings | 'CODE_TAKEN'>;
  /** The Provider row id of each of these codes that has one, in one read. */
  findIdsByCodes(codes: readonly ProviderCode[]): Promise<Map<ProviderCode, string>>;
}

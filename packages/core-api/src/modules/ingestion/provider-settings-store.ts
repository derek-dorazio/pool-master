/**
 * The Provider and ProviderLeague rows a task works from (#1997): read once at startup, then again
 * every minute, so an edit on the Providers page reaches every task without a database call per
 * provider request. The task that saves an edit takes it at once.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import { type ProviderCode, type ProviderLeagueSettings, type ProviderSettings } from '@poolmaster/shared/domain';
import { errorMessage } from '../../core/error-message';

/** How often a task reads the provider rows again. */
export const PROVIDER_SETTINGS_REFRESH_MS = 60_000;

export class ProviderSettingsStore {
  private providers: readonly ProviderSettings[] = [];
  private timer: NodeJS.Timeout | undefined;
  /** The one re-read a missed lookup started, while it runs. */
  private rereadingAfterMiss: Promise<void> | undefined;
  /** What runs each time the rows held change: after a read, and after a save this task took. */
  private readonly rowsChangedListeners: (() => void)[] = [];

  constructor(
    private readonly repository: Pick<ProviderSettingsRepository, 'findAll'>,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /** Reads every provider and its leagues. */
  async load(): Promise<void> {
    this.providers = await this.repository.findAll();
    this.rowsChanged();
  }

  /**
   * Runs `listener` each time the rows held change (#3282): after every read, and after a save
   * this task took. The provider wiring keeps each enabled row's adapter registered by it.
   */
  onRowsChanged(listener: () => void): void {
    this.rowsChangedListeners.push(listener);
  }

  private rowsChanged(): void {
    for (const listener of this.rowsChangedListeners) listener();
  }

  /** Reads the rows again every minute until `stop`; a failed read keeps the last rows and is logged. */
  start(refreshMs: number = PROVIDER_SETTINGS_REFRESH_MS): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      this.load().catch((error: unknown) => {
        this.logger?.error({ action: 'ingestion.providerSettings.refreshFailed', error: errorMessage(error) }, 'Could not read the provider settings again; keeping the last ones');
      });
    }, refreshMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Every provider, by code. */
  all(): readonly ProviderSettings[] {
    return this.providers;
  }

  /** The provider with this code; undefined when it has no row. */
  byCode(code: ProviderCode): ProviderSettings | undefined {
    return providerByCode(this.providers, code);
  }

  /** A provider's enabled leagues. */
  enabledLeagues(code: ProviderCode): ProviderLeagueSettings[] {
    return this.byCode(code)?.leagues.filter((league) => league.isEnabled) ?? [];
  }

  /** A provider league with its provider; undefined when no provider has it. */
  findLeague(providerLeagueId: string): { provider: ProviderSettings; league: ProviderLeagueSettings } | undefined {
    for (const provider of this.providers) {
      const league = provider.leagues.find((each) => each.id === providerLeagueId);
      if (league !== undefined) return { provider, league };
    }
    return undefined;
  }

  /**
   * Looks among the rows held, and on a miss reads the rows once more and looks again (#3282): a
   * provider league another task added seconds ago is found by a request that names it, without
   * waiting for the next minute's read. One extra read per miss, and no more.
   */
  async lookingAgain<Found>(look: () => Found | undefined): Promise<Found | undefined> {
    const held = look();
    if (held !== undefined) return held;
    await this.load();
    return look();
  }

  /**
   * Resolves once this task holds the Provider row with this id, or has read the rows once more
   * looking for it (#3282): the background job runner awaits it before a job that names a
   * provider, so a job for a provider another task made seconds ago finds it running here. A row
   * held, switched on or off, reads nothing.
   */
  async holdingProvider(providerId: string): Promise<void> {
    await this.lookingAgain(() => this.providers.find((provider) => provider.id === providerId));
  }

  /**
   * Starts reading the rows again after a synchronous lookup missed a provider league (#3282,
   * `catalogProviderLeague`), without being waited for: a league another task added seconds ago is
   * held once the read settles. Misses while one such read runs start no second one, and a failed
   * read keeps the last rows and is logged.
   */
  rereadAfterMiss(providerLeagueId: string): void {
    this.rereadAfter({ action: 'ingestion.providerSettings.leagueMissed', providerLeagueId }, 'A provider league is not among the provider rows this task holds; reading the rows again');
  }

  /**
   * The same for a provider no row held names (#3282, the provider registry's miss): a provider
   * another task made seconds ago is held, and its adapter registered, once the read settles.
   */
  rereadAfterMissedProvider(providerCode: ProviderCode): void {
    this.rereadAfter({ action: 'ingestion.providerSettings.providerMissed', providerCode }, 'A provider is not among the provider rows this task holds; reading the rows again');
  }

  private rereadAfter(missed: { action: string; providerLeagueId?: string; providerCode?: ProviderCode }, message: string): void {
    this.logger?.warn({ ...missed, rereading: this.rereadingAfterMiss === undefined }, message);
    if (this.rereadingAfterMiss !== undefined) return;
    this.rereadingAfterMiss = this.load()
      .catch((error: unknown) => {
        this.logger?.error({ ...missed, action: 'ingestion.providerSettings.refreshFailed', error: errorMessage(error) }, 'Could not read the provider settings again after a missed lookup; keeping the last ones');
      })
      .finally(() => {
        this.rereadingAfterMiss = undefined;
      });
  }

  /** Takes a provider as just saved, so the saving task need not wait for the next read. */
  replace(saved: ProviderSettings): void {
    this.providers = this.providers.some((provider) => provider.id === saved.id)
      ? this.providers.map((provider) => (provider.id === saved.id ? saved : provider))
      : [...this.providers, saved].sort((a, b) => a.code.localeCompare(b.code));
    this.rowsChanged();
  }
}

/** The provider with this code among these; undefined when none has it. */
export function providerByCode(providers: readonly ProviderSettings[], code: ProviderCode): ProviderSettings | undefined {
  return new Map(providers.map((provider) => [provider.code, provider] as const)).get(code);
}

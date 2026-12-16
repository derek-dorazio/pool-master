/**
 * ProviderRegistry — the provider adapters built in this task, by Provider code (#2073).
 *
 * It is wiring (#3383): an adapter is registered once per Provider code as the task starts, and
 * the registry holds no Provider row. Whether a provider runs is two facts: its adapter was built
 * here (its secret is set on this task), and its row, as the work that asks just read it, is
 * switched on. So switching a provider on or off takes hold at the next piece of work, on every
 * task, with nothing rebuilt.
 *
 * A sport league's provider is the one its selected provider mapping names, never one chosen for
 * its sport: two leagues of one sport may sync from different providers. The active service tier
 * calls only explicitly configured providers; there is no in-process fallback provider, since one
 * would mask real configuration and ingestion defects.
 */

import { syncProviderOf, type ProviderCode, type ProviderEventScope, type ProviderRow, type ProviderSyncKind, type SportLeagueProviderMapping, type SportLeagueSyncKindProvider } from '@poolmaster/shared/domain';
import type { SportDataProvider } from './provider-interface';

/**
 * A sport league whose provider cannot be resolved (#2073): it has no selected provider mapping
 * (422 SPORT_LEAGUE_NOT_SYNCED), or the provider that mapping names is switched off or was not
 * built in this task (404 PROVIDER_NOT_FOUND). Neither falls back to another provider of the sport.
 */
export class LeagueProviderNotResolvedError extends Error {
  readonly statusCode: 404 | 422;

  constructor(message: string, readonly code: 'SPORT_LEAGUE_NOT_SYNCED' | 'PROVIDER_NOT_FOUND') {
    super(message);
    this.name = 'LeagueProviderNotResolvedError';
    this.statusCode = code === 'PROVIDER_NOT_FOUND' ? 404 : 422;
  }
}

/** A sport league as resolving its provider needs it: the provider mapping each synced kind reads (#3288). */
export interface LeagueProviderSource<M extends ResolvableMapping> {
  name: string;
  syncProviders: readonly SportLeagueSyncKindProvider<M>[];
}

/** A provider mapping as resolving its provider needs it. */
type ResolvableMapping = Pick<SportLeagueProviderMapping, 'providerCode' | 'providerName' | 'providerIsEnabled'>;

export class ProviderRegistry {
  private readonly providers = new Map<ProviderCode, SportDataProvider>();
  /** Registers a Provider code's adapter as the task starts, in place of any earlier one of the same code. */
  register(provider: SportDataProvider): void {
    this.providers.set(provider.providerCode, provider);
  }

  /** The adapter built for this Provider code, or null when none was built here. It says nothing of the Provider's row. */
  byCode(code: ProviderCode): SportDataProvider | null {
    return this.providers.get(code) ?? null;
  }

  /** The Provider codes whose adapter was built here. */
  builtCodes(): ReadonlySet<ProviderCode> {
    return new Set(this.providers.keys());
  }

  /**
   * The adapter of a provider that runs here: its row, as the caller just read it, is switched on,
   * and its adapter was built in this task. Null otherwise.
   */
  running(provider: Pick<ProviderRow, 'code' | 'isEnabled'>): SportDataProvider | null {
    return provider.isEnabled ? this.byCode(provider.code) : null;
  }

  /**
   * The adapter an event's reads go to (#3383): that of the provider whose row the event's feed
   * scope read joined, while that row is switched on and its adapter was built here. Null
   * otherwise. An event with no feed scope (its league no longer syncs from the provider its feed
   * id names) has no row to go by, so no provider is running for it.
   */
  forEvent(scope: Pick<ProviderEventScope, 'providerLeague'> | null): SportDataProvider | null {
    return scope === null ? null : this.running(scope.providerLeague.provider);
  }

  /**
   * The provider a sport league's sync of `kind` reads (#3288): the one the kind's provider mapping
   * names, with that mapping. Throws `LeagueProviderNotResolvedError` for a league that does not
   * sync the kind, or whose provider for it is not running here.
   */
  forLeague<M extends ResolvableMapping>(league: LeagueProviderSource<M>, kind: ProviderSyncKind): { provider: SportDataProvider; mapping: M } {
    const mapping = syncProviderOf(league, kind);
    if (mapping === null) {
      throw new LeagueProviderNotResolvedError(`${league.name} has no provider for its ${kind} sync, so no provider syncs it.`, 'SPORT_LEAGUE_NOT_SYNCED');
    }
    return this.forMapping(league.name, mapping);
  }

  /**
   * The provider of one of a sport league's mappings, whether or not a sync of the league reads it
   * yet (#2032: a switch's re-map reads the mapping it will switch to). Throws
   * `LeagueProviderNotResolvedError` when that provider is not running here.
   */
  forMapping<M extends ResolvableMapping>(leagueName: string, mapping: M): { provider: SportDataProvider; mapping: M } {
    const provider = this.running({ code: mapping.providerCode, isEnabled: mapping.providerIsEnabled });
    if (provider === null) {
      throw new LeagueProviderNotResolvedError(`${leagueName} syncs from ${mapping.providerName}, which is not running here.`, 'PROVIDER_NOT_FOUND');
    }
    return { provider, mapping };
  }
}

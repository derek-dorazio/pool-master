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

import type { ProviderCode, ProviderEventScope, ProviderRow, SportLeagueProviderMapping } from '@poolmaster/shared/domain';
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

/** A sport league as resolving its provider needs it: its selected mapping's provider. */
export interface LeagueProviderSource<M extends Pick<SportLeagueProviderMapping, 'providerCode' | 'providerName' | 'providerIsEnabled'>> {
  name: string;
  selectedProviderMapping: M | null;
}

export class ProviderRegistry {
  private readonly providers = new Map<ProviderCode, SportDataProvider>();
  /** The same adapters by the id their feeds carry, for events and runs that name them by it. */
  private readonly bySource = new Map<string, SportDataProvider>();

  /** Registers a Provider code's adapter as the task starts, in place of any earlier one of the same code. */
  register(provider: SportDataProvider): void {
    const replaced = this.providers.get(provider.providerCode);
    if (replaced !== undefined) this.bySource.delete(replaced.providerId);
    this.providers.set(provider.providerCode, provider);
    this.bySource.set(provider.providerId, provider);
  }

  /** The adapter built for this Provider code, or null when none was built here. It says nothing of the Provider's row. */
  byCode(code: ProviderCode): SportDataProvider | null {
    return this.providers.get(code) ?? null;
  }

  /**
   * The adapter whose feed carries this provider id (`balldontlie`), as events and sync runs name
   * it; null for an id no Provider carries, or one whose adapter was not built here.
   */
  bySourceId(providerId: string): SportDataProvider | null {
    return this.bySource.get(providerId) ?? null;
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
   * The adapter an event's reads go to (#3383): that of the provider its feed carries the id of,
   * while the provider's row, which the event's feed scope read joined, is switched on. Null when
   * the provider is switched off or its adapter was not built here. An event with no feed scope
   * names no provider league, so it has no row to go by: its adapter is answered as built, and
   * reads nothing for it.
   */
  forEvent(providerId: string, scope: Pick<ProviderEventScope, 'providerLeague'> | null): SportDataProvider | null {
    return scope === null ? this.bySourceId(providerId) : this.running(scope.providerLeague.provider);
  }

  /**
   * The provider a sport league syncs from: the one its selected provider mapping names, with that
   * mapping. Throws `LeagueProviderNotResolvedError` for a league with no selected mapping, or whose
   * provider is not running here.
   */
  forLeague<M extends Pick<SportLeagueProviderMapping, 'providerCode' | 'providerName' | 'providerIsEnabled'>>(league: LeagueProviderSource<M>): { provider: SportDataProvider; mapping: M } {
    const mapping = league.selectedProviderMapping;
    if (mapping === null) {
      throw new LeagueProviderNotResolvedError(`${league.name} has no selected provider mapping, so no provider syncs it.`, 'SPORT_LEAGUE_NOT_SYNCED');
    }
    const provider = this.running({ code: mapping.providerCode, isEnabled: mapping.providerIsEnabled });
    if (provider === null) {
      throw new LeagueProviderNotResolvedError(`${league.name} syncs from ${mapping.providerName}, which is not running here.`, 'PROVIDER_NOT_FOUND');
    }
    return { provider, mapping };
  }
}

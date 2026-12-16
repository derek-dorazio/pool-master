/**
 * Which sport leagues are synced here (#2073): each active league whose selected provider mapping
 * names a provider that is switched on, as the leagues' own read found its row (#3383), and whose
 * adapter was built on this task. The sync tick and the provider findings check (#2921)
 * both start from this one list.
 */

import type { EventSyncedLeague, ProviderLeaguePace, SyncedLeagueRef } from '@poolmaster/shared/db';
import type { ProviderCode, SportLeague } from '@poolmaster/shared/domain';

/** A synced league, with the provider its selected mapping names. */
export interface SyncedLeagueMapping extends SyncedLeagueRef {
  providerCode: ProviderCode;
  /** The feed's id for its provider, as the league's mapping carries it. */
  providerId: string;
  /** The Provider row (`providers.id`) the mapping joined, as the league's findings are raised under it (#3406). */
  providerRowId: string;
  /** The provider's league (`providerLeagues.id`). */
  providerLeagueId: string;
  /** Its provider league's own settings, read with the league (#3384). */
  pace: ProviderLeaguePace;
  /**
   * The league's sync row of each kind it syncs (#3288): a kind with no row is not synced, so the
   * tick asks `syncProviderOf` for a kind before it queues that kind's job.
   */
  syncProviders: SportLeague['syncProviders'];
}

/** Each active league synced from a provider that is switched on and one of `builtProviderCodes`, in the order given. */
export function syncedLeagueMappings(leagues: readonly EventSyncedLeague[], builtProviderCodes: ReadonlySet<ProviderCode>): SyncedLeagueMapping[] {
  return leagues.flatMap((league) => {
    const mapping = league.eventsMapping;
    if (!league.isActive || !mapping.providerIsEnabled || !builtProviderCodes.has(mapping.providerCode)) return [];
    return [{
      sportLeagueId: league.id,
      sportLeagueProviderMappingId: mapping.id,
      providerCode: mapping.providerCode,
      providerId: mapping.providerId,
      providerRowId: mapping.providerRowId,
      providerLeagueId: mapping.providerLeagueId,
      pace: league.providerLeaguePace,
      syncProviders: league.syncProviders,
    }];
  });
}

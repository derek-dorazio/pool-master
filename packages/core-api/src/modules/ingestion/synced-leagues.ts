/**
 * Which sport leagues are synced here (#2073): each active league whose selected provider mapping
 * names a provider that is switched on, as the leagues' own read found its row (#3383), and whose
 * adapter was built on this task. The sync tick and the provider findings check (#2921)
 * both start from this one list.
 */

import type { SyncedLeagueRef } from '@poolmaster/shared/db';
import type { ProviderCode, SportLeague } from '@poolmaster/shared/domain';
import { syncProviderOf, ProviderSyncKind } from '@poolmaster/shared/domain';

/** A synced league, with the provider its selected mapping names. */
export interface SyncedLeagueMapping extends SyncedLeagueRef {
  providerCode: ProviderCode;
  /** The feed's id for its provider, as the league's mapping carries it. */
  providerId: string;
  /** The provider's league (`providerLeagues.id`), whose Provider row settings pace the league. */
  providerLeagueId: string;
}

/** Each active league synced from a provider that is switched on and one of `builtProviderCodes`, in the order given. */
export function syncedLeagueMappings(leagues: readonly SportLeague[], builtProviderCodes: ReadonlySet<ProviderCode>): SyncedLeagueMapping[] {
  return leagues.flatMap((league) => {
    // The tick and the findings check go by the provider the league's events sync reads (#3288).
    const mapping = syncProviderOf(league, ProviderSyncKind.EVENTS);
    if (!league.isActive || mapping === null || !mapping.providerIsEnabled || !builtProviderCodes.has(mapping.providerCode)) return [];
    return [{
      sportLeagueId: league.id,
      sportLeagueProviderMappingId: mapping.id,
      providerCode: mapping.providerCode,
      providerId: mapping.providerId,
      providerLeagueId: mapping.providerLeagueId,
    }];
  });
}

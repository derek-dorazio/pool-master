/**
 * The findings about root admin overrides an automatic write met (#3281): raised from the flags
 * `decideAutoWrite` answers, and resolved once their overrides close. One home for both, so the
 * sync's writers (through `ProviderSyncFindingService`) and the tiering and pricing calculation
 * (#3287) raise them alike. Built from the findings repository and the clock alone, so a service
 * built before the findings service can take it.
 */
import type { ProviderSyncFindingRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity } from '@poolmaster/shared/domain';
import type { Clock } from '../../../core/clock';
import { AutoWriteFlag, type AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';

/** The finding each flag of an automatic write on a root admin's override raises (#3281). */
const OVERRIDE_FLAG_KINDS = {
  [AutoWriteFlag.FEED_DISAGREES]: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE,
  [AutoWriteFlag.FILL_REPLACED]: ProviderSyncFindingKind.ADMIN_FILL_REPLACED,
} as const satisfies { readonly [Flag in AutoWriteFlag]: ProviderSyncFindingKind };

export interface OverrideFindingsDeps {
  repository: Pick<ProviderSyncFindingRepository, 'raise' | 'resolveOpenOfOverrides'>;
  now: Clock;
}

export class OverrideFindings {
  constructor(private readonly deps: OverrideFindingsDeps) {}

  /**
   * The findings about root admin overrides one automatic write met (#3281): a correction the feed
   * differs from raises FEED_DISAGREES_WITH_OVERRIDE, a fill the feed replaced raises
   * ADMIN_FILL_REPLACED, each a WARNING naming its override, raised once and bumped by each later
   * run that still holds. One raise for the batch; none for no flag. They name no provider (#3349):
   * they are about the override, so a provider switch leaves them open. A Season's override (#2644)
   * names no event.
   */
  async raiseOverrideFlags(input: { sportLeagueId: string; sportEventId: string | null; flags: readonly AdminOverrideFlagRaise[] }): Promise<void> {
    if (input.flags.length === 0) return;
    await this.deps.repository.raise(input.flags.map(({ overrideId, flag }) => ({
      kind: OVERRIDE_FLAG_KINDS[flag],
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      adminOverrideId: overrideId,
    })), this.deps.now(), []);
  }

  /**
   * These overrides closed, or were kept over the feed (#3281): each one's open
   * FEED_DISAGREES_WITH_OVERRIDE resolves. A replaced fill's ADMIN_FILL_REPLACED is about a closed
   * override and stays until a root admin closes it. Answers how many resolved.
   */
  async resolveOfClosedOverrides(adminOverrideIds: readonly string[]): Promise<number> {
    return this.deps.repository.resolveOpenOfOverrides({ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, adminOverrideIds, resolvedByUserId: null }, this.deps.now());
  }
}

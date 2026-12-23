/**
 * The scope locks behind the service port (#3501, #3555), over the unit of work's `RowLocks`: the
 * only switch from a kind of scope to its row lock. A new kind does not compile without one here.
 */

import type { ScopeLocks } from '@poolmaster/shared/db';
import { AdminOverrideLockScope, type AdminOverrideScope } from '@poolmaster/shared/domain';
import type { RowLocks } from './row-locks';

export class PrismaScopeLocks implements ScopeLocks {
  constructor(private readonly locks: Pick<RowLocks, 'sportEvent' | 'sportEventsAtOnce' | 'sportLeagueSeason' | 'sportLeagueSeasonsAtOnce' | 'participantsForOverrides'>) {}

  /** Each kind of scope's lock of several rows, in one statement in id order. */
  private readonly lockMany: { readonly [Kind in AdminOverrideLockScope]: (ids: readonly string[]) => Promise<unknown> } = {
    [AdminOverrideLockScope.SPORT_EVENT]: (ids) => this.locks.sportEventsAtOnce(ids),
    [AdminOverrideLockScope.SEASON]: (ids) => this.locks.sportLeagueSeasonsAtOnce(ids),
    [AdminOverrideLockScope.PARTICIPANT]: (ids) => this.locks.participantsForOverrides(ids),
  };

  /** Each kind of scope's lock of one row: a new kind does not compile without its case. */
  async lock(scope: AdminOverrideScope): Promise<void> {
    switch (scope.kind) {
      case AdminOverrideLockScope.SPORT_EVENT:
        await this.locks.sportEvent(scope.sportEventId);
        return;
      case AdminOverrideLockScope.SEASON:
        await this.locks.sportLeagueSeason(scope.sportLeagueSeasonId);
        return;
      case AdminOverrideLockScope.PARTICIPANT:
        // A participants' scope names its rows already (#3285): taken in id order in one statement.
        await this.locks.participantsForOverrides(scope.participantIds);
        return;
    }
  }

  async lockEach(kind: AdminOverrideLockScope, ids: readonly string[]): Promise<void> {
    await this.lockMany[kind](ids);
  }
}

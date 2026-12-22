/**
 * The scope locks behind the service port (#3501, #3555), over the unit of work's `RowLocks`: the
 * only switch from a kind of scope to its row lock. A new kind does not compile without one here.
 */

import type { ScopeLocks } from '@poolmaster/shared/db';
import { AdminOverrideLockScope, type AdminOverrideScope } from '@poolmaster/shared/domain';
import type { RowLocks } from './row-locks';

export class PrismaScopeLocks implements ScopeLocks {
  constructor(private readonly locks: Pick<RowLocks, 'sportEvent' | 'sportEventsAtOnce'>) {}

  /** Each kind of scope's lock of one row. */
  private readonly lockOne: { readonly [Kind in AdminOverrideLockScope]: (scope: Extract<AdminOverrideScope, { kind: Kind }>) => Promise<unknown> } = {
    [AdminOverrideLockScope.SPORT_EVENT]: (scope) => this.locks.sportEvent(scope.sportEventId),
  };

  /** Each kind of scope's lock of several rows, in one statement in id order. */
  private readonly lockMany: { readonly [Kind in AdminOverrideLockScope]: (ids: readonly string[]) => Promise<unknown> } = {
    [AdminOverrideLockScope.SPORT_EVENT]: (ids) => this.locks.sportEventsAtOnce(ids),
  };

  async lock(scope: AdminOverrideScope): Promise<void> {
    await this.lockOne[scope.kind](scope);
  }

  async lockEach(kind: AdminOverrideLockScope, ids: readonly string[]): Promise<void> {
    await this.lockMany[kind](ids);
  }
}

/**
 * The sport event's row lock behind the service port (#3555), over the unit of work's `RowLocks`.
 */

import type { SportEventLocks } from '@poolmaster/shared/db';
import type { RowLocks } from './row-locks';

export class PrismaSportEventLocks implements SportEventLocks {
  constructor(private readonly locks: Pick<RowLocks, 'sportEvent' | 'sportEventsAtOnce'>) {}

  async lockEvent(sportEventId: string): Promise<void> {
    await this.locks.sportEvent(sportEventId);
  }

  async lockEvents(sportEventIds: readonly string[]): Promise<void> {
    await this.locks.sportEventsAtOnce(sportEventIds);
  }
}

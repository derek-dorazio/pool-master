import { SeasonSlotStatus } from '@poolmaster/contract';
import { isLocked } from './lock-time';
import { firstAndLastBy } from './list-picks';

/** What the current-slot rule reads of a covered slot: its status, its lock (#3078) and its play order. */
export type CoveredSlotTiming = {
  readonly status: SeasonSlotStatus;
  readonly locksAt: Date | null;
  readonly playOrder: number;
};

const byPlayOrder = (left: CoveredSlotTiming, right: CoveredSlotTiming): number => left.playOrder - right.playOrder;

/**
 * The slot a contest's pages open on when none is named (#2014), the one place it is worked out:
 * its first covered slot whose lock has not passed (the one being picked, by the one "locked" rule
 * `isLocked`, #3078), else its last (the latest played), both by the slots' play order. A slot with
 * no lock yet has not locked, and a cancelled one is passed over. Undefined only for a contest that
 * covers none.
 */
export function currentCoveredSlot<Slot extends CoveredSlotTiming>(slots: readonly Slot[], now: Date): Slot | undefined {
  // A cancelled slot never locks, and is never the one being picked.
  const open = slots.filter((slot) => slot.status !== SeasonSlotStatus.CANCELLED && !isLocked(slot, now));
  return firstAndLastBy(open, byPlayOrder)?.first ?? firstAndLastBy(slots, byPlayOrder)?.last;
}

/**
 * The latest covered slot that has locked, by play order: the one whose results a page of results
 * opens on (#4105). A cancelled slot is passed over. Undefined before any has locked.
 *
 * Don't use for: the slot being picked. Use `currentCoveredSlot`.
 */
export function latestLockedSlot<Slot extends CoveredSlotTiming>(slots: readonly Slot[], now: Date): Slot | undefined {
  const locked = slots.filter((slot) => slot.status !== SeasonSlotStatus.CANCELLED && isLocked(slot, now));
  return firstAndLastBy(locked, byPlayOrder)?.last;
}

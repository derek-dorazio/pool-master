import { SeasonSlotStatus } from '@poolmaster/contract';
import { isLocked } from './lock-time';

/** What the current-slot rule reads of a covered slot: its status and its lock (#3078). */
export type CoveredSlotTiming = {
  readonly status: SeasonSlotStatus;
  readonly locksAt: Date | null;
};

/**
 * The slot a contest's pages open on when none is named (#2014), the one place it is worked out:
 * its first covered slot whose lock has not passed (the one being picked, by the one "locked" rule
 * `isLocked`, #3078), else its last (the latest played). A slot with no lock yet has not locked, and
 * a cancelled one is passed over. `slots` are in play order; undefined only for a contest that
 * covers none.
 */
export function currentCoveredSlot<Slot extends CoveredSlotTiming>(slots: readonly Slot[], now: Date): Slot | undefined {
  // A cancelled slot never locks, and is never the one being picked.
  // poolmaster-allow-position: play order, so the last covered slot is the latest played
  return slots.find((slot) => slot.status !== SeasonSlotStatus.CANCELLED && !isLocked(slot, now)) ?? slots.at(-1);
}

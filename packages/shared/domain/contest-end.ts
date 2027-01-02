/**
 * Where a contest ended (#4625). Most run their whole coverage; one that is decided sooner (a
 * survivor with one entry left, or none) ends on the slot that decided it, which settlement saves as
 * it completes the contest. The slots after it are still covered, and the contest plays none of
 * them: nothing settles, shows or waits on one. Once ended, a contest does not start again.
 */

/** A covered slot with whether the contest ended before it, as the contests adapter marks it (`markSlotsAfterEnd`). */
interface SlotWithEnd { readonly isAfterEnd: boolean }

/**
 * Covered slots, in play order, each marked with whether the contest ended before it:
 * `endedEarlyOnSlotId` is the contest's own covered slot it ended early on, null for one that is
 * not over or ran its whole coverage. Called as a contest is read, and by the settle that ends it.
 */
export function markSlotsAfterEnd<Slot extends { readonly contestSeasonSlotId: string }>(slots: readonly Slot[], endedEarlyOnSlotId: string | null): (Slot & SlotWithEnd)[] {
  const endsAt = endedEarlyOnSlotId === null ? slots.length : slots.findIndex((slot) => slot.contestSeasonSlotId === endedEarlyOnSlotId);
  if (endsAt < 0) throw new Error(`The contest ended on slot ${String(endedEarlyOnSlotId)}, which it does not cover.`);
  return slots.map((slot, index) => ({ ...slot, isAfterEnd: index > endsAt }));
}

/**
 * The covered slots a contest plays: all of them, but those after the one it ended early on. The
 * one answer every settle path, board and page takes, so none settles or shows a week past the end.
 * Don't use for: what the contest was set up to cover (its `coveredSlots`), which its name, its cups
 * and the one-contest-per-format rule go by.
 */
export function slotsPlayed<Slot extends SlotWithEnd>(slots: readonly Slot[]): Slot[] {
  return slots.filter((slot) => !slot.isAfterEnd);
}

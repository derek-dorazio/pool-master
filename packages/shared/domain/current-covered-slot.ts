import { hasSeasonSlotStarted, SeasonSlotStatus, type SeasonSlotStartTiming, type SportEventStatus } from './enums';

/** What the current-slot rule reads of a covered slot: what the one "slot started" rule reads, and its event. */
export type CoveredSlotTiming = SeasonSlotStartTiming & {
  readonly sportEventId: string | null;
};

/** What it reads of the event that plays a slot. */
export type CoveredSlotEventTiming = {
  readonly status: SportEventStatus;
  readonly startDate: Date;
};

/**
 * The slot a contest's pages open on when none is named (#2014), the one place it is worked out:
 * its first covered slot that has not started (the one being picked), else its last (the latest
 * played). A slot has started by the one rule, `hasSeasonSlotStarted` (#2625); a slot no event
 * plays yet has not, and a cancelled one is passed over. `slots` are in play order; undefined only
 * for a contest that covers none.
 */
export function currentCoveredSlot<Slot extends CoveredSlotTiming>(
  slots: readonly Slot[],
  eventsById: ReadonlyMap<string, CoveredSlotEventTiming>,
  now: Date,
): Slot | undefined {
  const hasStarted = (slot: Slot): boolean => {
    const event = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
    return event !== undefined && hasSeasonSlotStarted(slot, event, now);
  };
  // A cancelled slot never starts, and is never the one being picked.
  // poolmaster-allow-position: play order, so the last covered slot is the latest played
  return slots.find((slot) => slot.status !== SeasonSlotStatus.CANCELLED && !hasStarted(slot)) ?? slots.at(-1);
}

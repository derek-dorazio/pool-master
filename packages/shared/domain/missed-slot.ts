/**
 * Whether an entry missed a covered slot of its contest, and whether it went out before one: facts
 * of the entry and its slots, whichever answer states them. They read nothing.
 */
import { ContestEntryStatus, SeasonSlotStatus, SportEventStatus } from '@poolmaster/contract';
import { contestEntrySlotStatus, picksSlotBySlot, type EntrySlotStatuses } from './contest-events';
import { hasSportEventStarted } from './sport-event-status';
import type { Contest, ContestCoveredSlot } from './types';

/**
 * Whether an entry missed a slot (#2633, #4381): the slot's window closed with nothing submitted, so
 * the slot counts for nothing and takes no picks. An entry out in an earlier slot had no picks to
 * make there, and missed nothing. The pick saves refuse by it, and the pick screen and an entry's
 * standing show it.
 */
export function isSlotMissed(
  window: Parameters<typeof hasSportEventStarted>[0],
  entry: { submitted: boolean; out: boolean },
  now: Date,
): boolean {
  return !entry.submitted && !entry.out && hasSportEventStarted(window, now);
}

/** When a covered slot closes: its lock, null while it has none and when it is cancelled, which closes nothing. */
export function coveredSlotLock(slot: Pick<ContestCoveredSlot, 'status' | 'locksAt'>): Date | null {
  return slot.status === SeasonSlotStatus.CANCELLED ? null : slot.locksAt;
}

/** Whether an entry went out in a slot of the contest before this one, given the slot that put it out, null while it is in: it picks no later slot. */
export function isOutBeforeSlot(contest: { coveredSlots: readonly Pick<ContestCoveredSlot, 'contestSeasonSlotId'>[] }, eliminatedInSlotId: string | null, contestSeasonSlotId: string): boolean {
  if (eliminatedInSlotId === null) return false;
  const placeOf = (slotId: string) => contest.coveredSlots.findIndex((covered) => covered.contestSeasonSlotId === slotId);
  return placeOf(eliminatedInSlotId) < placeOf(contestSeasonSlotId);
}

/**
 * Whether an entry missed one covered slot (`isSlotMissed`), from the slot's own lock
 * (`coveredSlotLock`), in a contest picked slot by slot. False in a contest picked once, whose
 * one window is not a slot's. `eliminatedInSlotId` is the slot that put the entry out, null while it
 * is in and where nothing puts an entry out.
 */
export function hasMissedCoveredSlot(
  contest: Pick<Contest, 'contestType' | 'coveredSlots'>,
  entry: EntrySlotStatuses,
  slot: Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'status' | 'locksAt'>,
  eliminatedInSlotId: string | null,
  now: Date,
): boolean {
  if (!picksSlotBySlot(contest)) return false;
  const window = { status: SportEventStatus.SCHEDULED, startDate: coveredSlotLock(slot) };
  return isSlotMissed(window, {
    submitted: contestEntrySlotStatus(entry, slot.contestSeasonSlotId) === ContestEntryStatus.SUBMITTED,
    out: isOutBeforeSlot(contest, eliminatedInSlotId, slot.contestSeasonSlotId),
  }, now);
}

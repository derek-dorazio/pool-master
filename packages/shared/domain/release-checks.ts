/**
 * The ready checks a DRAFT sport event must pass before it is released for contests (#1823).
 * One server-side evaluation answers the manual "Release for contests", the automatic release
 * sweep and the event read alike; each check carries the value it was judged on, so a held
 * release can say what held it and the log can show it later.
 */
import { type CompetitionFormat, ReleaseCheckHold, ReleaseCheckKey, SeasonSlotStatus, SlotPairing, type SportEventStatus } from '@poolmaster/contract';
import { hasSeasonSlotStarted, type SeasonSlotStartTiming } from './sport-event-status';

/**
 * The checks only the automatic release waits for (#1823). A root admin's "Release for contests"
 * is refused by the others alone, as it was before the automatic release: the admin judges an
 * event whose rounds or league setups are not in place yet, which the sweep never
 * does on its own.
 */
const AUTOMATIC_RELEASE_ONLY_CHECKS: ReadonlySet<ReleaseCheckKey> = new Set([
  ReleaseCheckKey.ROUNDS_SCHEDULED,
  ReleaseCheckKey.CONTEST_SETUPS_ON,
]);

/** The checks whose hold depends on the automatic release window (#2049): seeds and seats. */
export type WindowedReleaseCheckKey = typeof ReleaseCheckKey.SEEDS_PRESENT | typeof ReleaseCheckKey.SEATS_FILLED;

/** Which releases a failing check of this key holds, for every key but the seeds and seats checks, whose hold depends on the window. */
export function releaseCheckHoldOf(key: Exclude<ReleaseCheckKey, WindowedReleaseCheckKey>): ReleaseCheckHold {
  return AUTOMATIC_RELEASE_ONLY_CHECKS.has(key) ? ReleaseCheckHold.AUTOMATIC_RELEASE : ReleaseCheckHold.EVERY_RELEASE;
}

/** Whether a slot paired this way needs its field's seeds (#2049): a reseeded slot pairs its winners by seed. */
const PAIRING_NEEDS_SEEDS: Readonly<Record<SlotPairing, boolean>> = {
  [SlotPairing.FIXED]: false,
  [SlotPairing.RESEEDED]: true,
};

/** Whether a slot pairing needs seeds to be set before release. */
export function pairingNeedsSeeds(pairing: SlotPairing): boolean {
  return PAIRING_NEEDS_SEEDS[pairing];
}

/**
 * The event's next slot still to start (#2049, #2020), or null when none is ahead: of the slots
 * that have not started by the one rule (`hasSeasonSlotStarted`), the one starting earliest, the
 * first of them in play order on a tie, so callers pass the slots in play order. A cancelled slot,
 * and one with no start yet (a playoff round the sync has not placed), is no next slot.
 */
function slotToStartNext<Slot extends SeasonSlotStartTiming>(
  slots: readonly Slot[],
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): Slot | null {
  // The slot rule counts a cancelled or unscheduled slot as not started, which is right for a
  // cutoff; here neither is a slot to start, so both are left out before the rule is asked.
  return slots.reduce<Slot | null>((soonest, slot) => (
    slot.status === SeasonSlotStatus.CANCELLED || slot.startsAt === null || hasSeasonSlotStarted(slot, event, now)
      || (soonest?.startsAt != null && soonest.startsAt.getTime() <= slot.startsAt.getTime())
      ? soonest
      : slot
  ), null);
}

/**
 * Whether some slot of the event is still to start (#3278): not cancelled, and not started by the
 * one rule (`hasSeasonSlotStarted`). Unlike `slotToStartNext`, a slot with no start yet counts:
 * it has not started, it only has no date to give. An event with none left can take no contest
 * any more, so a release serves nothing and the field sync does not tier or price it.
 */
export function hasSlotLeftToStart(
  slots: readonly SeasonSlotStartTiming[],
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): boolean {
  return slots.some((slot) => slot.status !== SeasonSlotStatus.CANCELLED && !hasSeasonSlotStarted(slot, event, now));
}

/** When the event's next slot still to start (`slotToStartNext`) starts, or null when none is ahead. */
export function nextSlotToStart(
  slots: readonly SeasonSlotStartTiming[],
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): Date | null {
  return slotToStartNext(slots, event, now)?.startsAt ?? null;
}

/** One ready check's verdict, which releases it holds when it fails, and the value it was judged on, typed by the check. */
export type ReleaseCheck = { passed: boolean; holds: ReleaseCheckHold } & (
  | { key: typeof ReleaseCheckKey.ROUNDS_SCHEDULED; value: number }
  | { key: typeof ReleaseCheckKey.FIELD_LOADED; value: number }
  | { key: typeof ReleaseCheckKey.TIERS_ASSIGNED; value: number }
  | { key: typeof ReleaseCheckKey.TIERS_FILLED; value: number[] }
  | { key: typeof ReleaseCheckKey.PRICES_ASSIGNED; value: number | null }
  | { key: typeof ReleaseCheckKey.BRACKET_COMPLETE; value: string[] }
  | { key: typeof ReleaseCheckKey.SEEDS_PRESENT; value: number }
  | { key: typeof ReleaseCheckKey.SEATS_FILLED; value: { emptySeats: number; unnamedSeedGroups: string[] } }
  | { key: typeof ReleaseCheckKey.CONTEST_SETUPS_ON; value: number }
  | { key: typeof ReleaseCheckKey.FORMAT_SCORED; value: CompetitionFormat }
);

/** How one automatic release attempt ended (#1823). */
export const ReleaseAttemptOutcome = {
  /** Every check passed and the event was released. */
  RELEASED: 'RELEASED',
  /** A check failed; the event stays DRAFT and the next sweep tries again. */
  HELD: 'HELD',
  /** By the time the attempt ran the event was no longer one to release on its own: released already, unsynced, or out of its window. */
  SKIPPED: 'SKIPPED',
} as const;
export type ReleaseAttemptOutcome = (typeof ReleaseAttemptOutcome)[keyof typeof ReleaseAttemptOutcome];

/** Why a release attempt was skipped. */
export const ReleaseAttemptSkipReason = {
  NOT_DRAFT: 'NOT_DRAFT',
  NOT_SYNCED: 'NOT_SYNCED',
  AUTO_RELEASE_OFF: 'AUTO_RELEASE_OFF',
  OUTSIDE_WINDOW: 'OUTSIDE_WINDOW',
} as const;
export type ReleaseAttemptSkipReason = (typeof ReleaseAttemptSkipReason)[keyof typeof ReleaseAttemptSkipReason];

/** One automatic release attempt's result: what the release job reports and Activity shows. */
export type ReleaseAttemptResult =
  | { outcome: typeof ReleaseAttemptOutcome.RELEASED; checks: ReleaseCheck[] }
  /**
   * `sameHoldAsBefore`: the event's stored check already held it for exactly these failed checks
   * (#1865), so the attempt only moved the check's time and Activity keeps no row for it.
   */
  | { outcome: typeof ReleaseAttemptOutcome.HELD; checks: ReleaseCheck[]; sameHoldAsBefore: boolean }
  | { outcome: typeof ReleaseAttemptOutcome.SKIPPED; reason: ReleaseAttemptSkipReason };

/** The automatic release windows a sport league may set, in whole days; the database checks the same bounds (#1823). */
export const AUTO_RELEASE_DAYS_RANGE = { min: 1, max: 30 } as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether an event whose next slot starts at `nextStart` (`nextSlotToStart`) is inside an automatic
 * release window of `days` days: that start still ahead, and no more than that far away. An event
 * with no slot ahead never is.
 */
export function isWithinAutoReleaseWindow(nextStart: Date | null, days: number, now: Date): boolean {
  if (nextStart === null) return false;
  const msToStart = nextStart.getTime() - now.getTime();
  return msToStart > 0 && msToStart <= days * DAY_MS;
}

/** When an automatic release window of `days` days opens for a next slot starting at `nextStart`. */
export function autoReleaseWindowOpensAt(nextStart: Date, days: number): Date {
  return new Date(nextStart.getTime() - days * DAY_MS);
}

/** The latest start any sport league's automatic release window reaches from `now`. */
export function autoReleaseHorizon(now: Date): Date {
  return new Date(now.getTime() + AUTO_RELEASE_DAYS_RANGE.max * DAY_MS);
}

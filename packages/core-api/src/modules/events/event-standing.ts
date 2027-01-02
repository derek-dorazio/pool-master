/**
 * Everything an event read states that depends on the time or on whether its championship year is
 * closed: decided here, once, so the mapper copies it and takes no clock.
 */
import type { EventChangeRefusal } from '@poolmaster/contract';
import {
  eventSyncKindsOf,
  isSlotSetEditable,
  isTierSetEditable,
  offeredSlotStatusMoves,
  type AdminSlotStatusTarget,
} from '@poolmaster/shared/domain';
import { eventContestOpenings, type EventContestOpening } from '../contest-management/contest-opening';
import { yearChangeRefusalOf } from '../championship/year-open';
import { evaluateEventOperationalState } from './operational-timing';
import type { SportEventSummary } from './service';

export type SportEventView = Omit<SportEventSummary, 'tierSets'> & Pick<ReturnType<typeof evaluateEventOperationalState>, 'readinessStatus' | 'contestEligible'> & {
  /** Whether each contest type its sport league offers can start a contest on it now (#1929). */
  contestOpenings: EventContestOpening[];
  /** Whether its tier-set slot's tiers and prices take no change (an event covering no slot has no set). */
  tiersLocked: boolean;
  tierSets: Array<SportEventSummary['tierSets'][number] & { tiersLocked: boolean }>;
  /** The syncs a root admin can run on it now; none once its year is closed (#4017). */
  syncKinds: Array<ReturnType<typeof eventSyncKindsOf>[number]>;
  /** The status moves a root admin is offered on each covered slot, by Season slot id. */
  slotStatusMoves: ReadonlyMap<string, readonly AdminSlotStatusTarget[]>;
  /** The reason that stops every root admin change to it, by the rule `requireYearOpen` refuses by (#4053); null where that reason does not apply, and where the year was not read. */
  changeRefusal: EventChangeRefusal | null;
};

export function eventViewOf(summary: SportEventSummary, now: Date): SportEventView {
  const { event, sync, participantCount, slots, tierSetSlot, tierSets, offeredContestTypes } = summary;
  const yearClosed = summary.yearClosed === true;
  const { readinessStatus, contestEligible } = evaluateEventOperationalState({ status: event.status, startDate: event.startDate, participantCount, now });
  return {
    ...summary,
    readinessStatus,
    contestEligible,
    contestOpenings: eventContestOpenings({ ...event, participantCount, slots }, offeredContestTypes, now),
    // A closed championship year takes no tier or price write (#4017).
    tiersLocked: yearClosed || tierSetSlot === null || !isTierSetEditable(event, tierSetSlot, now),
    tierSets: tierSets.map((set) => ({ ...set, tiersLocked: yearClosed || !isSlotSetEditable(event, set.slot, set.setKind, now) })),
    // A sync of a closed championship year would write nothing (#4017).
    syncKinds: yearClosed ? [] : [...eventSyncKindsOf(sync, now)],
    slotStatusMoves: new Map(slots.map((slot) => [slot.id, offeredSlotStatusMoves(slot.status, { playedByEvent: true, yearClosed })])),
    changeRefusal: yearChangeRefusalOf(yearClosed),
  };
}

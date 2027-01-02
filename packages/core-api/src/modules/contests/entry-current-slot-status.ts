import { ContestEntryStatus, currentCoveredSlot, entryStatusOnCoveredSlot, slotsPlayed, type ContestEntry, type ContestWithDraw } from '@poolmaster/shared/domain';

/**
 * An entry's status on the slot its contest's pages open on (`currentCoveredSlot`): SUBMITTED once its
 * picks there are in, which is never a slot after the one the contest ended on (#4625). The one answer for the viewer's own rows of the entry list (#4593), their entry
 * whole, and their entries across a league. DRAFT in a contest that covers no slot.
 *
 * It hides nothing: ask it only for the viewer's own entries.
 * Don't use for: a slot that is named (`entryStatusOnCoveredSlot`).
 */
export function currentSlotStatusOf(contest: Pick<ContestWithDraw, 'coveredSlots' | 'typeDefinition'>, entry: Pick<ContestEntry, 'slots'>, now: Date): ContestEntryStatus {
  const slot = currentCoveredSlot(slotsPlayed(contest.coveredSlots), now);
  return slot === undefined ? ContestEntryStatus.DRAFT : entryStatusOnCoveredSlot(contest, entry, slot.contestSeasonSlotId);
}

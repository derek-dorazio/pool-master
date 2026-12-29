/**
 * The order a contest's covered slots are played in, over the rows a contest's read joins: how they
 * are read, what orders them, and the ordering, which is the domain's (`coveredSlotsInPlayOrder`).
 */
import type { Prisma } from '@prisma/client';
import { coveredSlotsInPlayOrder, type SportLeagueSlotDefinition } from '@poolmaster/shared/domain';
import { slotPlaceOf, type SlotPlaceRow } from './slot-place-select';

/**
 * The order a contest's covered slots are read in: by their event's start, then the slot's own
 * start, then id, so the read is the same every time. Their play order is `inPlayOrder`'s, applied
 * after the read: a slot not scheduled yet has no start (#2287), and two events may share one.
 */
export const COVERED_SLOT_ORDER: Prisma.ContestSeasonSlotOrderByWithRelationInput[] = [
  { seasonSlot: { eventSlot: { sportEvent: { startDate: 'asc' } } } },
  { seasonSlot: { startsAt: { sort: 'asc', nulls: 'last' } } },
  { sportLeagueSeasonCompetitionSlotId: 'asc' },
];

export type PlayOrderRow = {
  seasonSlot: {
    id: string;
    startsAt: Date | null;
    isTestData: boolean;
    definition: Pick<SportLeagueSlotDefinition, 'key' | 'slotKind' | 'weekNumber'> & SlotPlaceRow;
    eventSlot: { sportEventId: string } | null;
  };
};

/** A contest's covered slots, as `COVERED_SLOT_PLAY_ORDER_SELECT` reads them, in the order they are played (`coveredSlotsInPlayOrder`). */
export function inPlayOrder<T extends PlayOrderRow>(rows: readonly T[]): T[] {
  return coveredSlotsInPlayOrder(rows, ({ seasonSlot: { id, startsAt, isTestData, definition, eventSlot } }) => ({
    place: { id, startsAt, isTestData, ...definition, ...slotPlaceOf(definition) },
    sportEventId: eventSlot?.sportEventId ?? null,
  }));
}

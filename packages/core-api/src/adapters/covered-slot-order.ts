/**
 * The order a contest's covered slots are played in, over the rows a contest's read joins: what
 * orders them, and the ordering, which is the domain's (`coveredSlotsInPlayOrder`). Every such read
 * asks the database for no order: this one is complete, down to the slot's id.
 */
import { coveredSlotsInPlayOrder, type SportLeagueSlotDefinition } from '@poolmaster/shared/domain';
import { slotPlaceOf, type SlotPlaceRow } from './slot-place-select';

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

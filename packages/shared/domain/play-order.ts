/**
 * The one play order of a Season's slots (#2971 slice A): phase as a Season plays them, then each
 * phase's competitions by their order, then the slots within a competition (`compareSeasonSlots`:
 * by kind and week as their definitions are, a tournament by its start, a test slot after its
 * definition's synced slot, by start and then label), then by id, so the order never rests on the
 * order rows were read in. Every reader that puts slots in the order they are played reads it:
 * the slots a FROM_SLOT contest runs through, a contest's covered slots (and with them a survivor's
 * weeks), and the championship year's last slots.
 */
import type { SportLeagueSeasonSlot } from './sport-league-seasons';
import { compareSeasonSlots } from './sport-league-seasons';
import { compareSlotPlaces, type SlotPlace } from './sport-league-structure';

/** What the play order reads of a Season slot: where it sits, its definition's order, its start, and its id. */
export type PlayOrderSlot = SlotPlace
  & Pick<SportLeagueSeasonSlot, 'startsAt' | 'slotKind' | 'weekNumber' | 'key' | 'isTestData'>
  & { readonly id: string; readonly label?: string | null };

/** Two Season slots in play order. */
export function compareInPlayOrder(left: PlayOrderSlot, right: PlayOrderSlot): number {
  return compareSlotPlaces(left, right)
    || compareSeasonSlots({ ...left, label: left.label ?? null }, { ...right, label: right.label ?? null })
    || left.id.localeCompare(right.id);
}

/** What a contest's covered slot is put in play order by: its place, and the event that plays it, if any does. */
export interface CoveredSlotPlace {
  readonly place: PlayOrderSlot;
  readonly sportEventId: string | null;
}

/**
 * Covered slots put in the order they are played (#2016, #2287, #2971), whatever order they were
 * read in: an event's slots together, in the one play order (`compareInPlayOrder`: phase,
 * competition, then the slot within it), and the events, with each slot no event plays yet, in
 * the play order of their first slots. So a contest crossing from one competition to the next
 * reads its group stage before its knockout though both events are given one start, and its first
 * covered slot, where its entries' rows sit, never moves with a date.
 */
export function coveredSlotsInPlayOrder<Row>(rows: readonly Row[], read: (row: Row) => CoveredSlotPlace): Row[] {
  const keyed = rows.map((row) => {
    const { place, sportEventId } = read(row);
    // A slot no event plays is a group of its own.
    return { row, place, group: sportEventId ?? place.id };
  }).sort((a, b) => compareInPlayOrder(a.place, b.place));
  // Sorted, so a group is first met at its first slot in play order: a set keeps that order.
  const rank = new Map([...new Set(keyed.map(({ group }) => group))].map((group, index) => [group, index]));
  // A stable sort: within a group the play order stands.
  return keyed.sort((a, b) => Number(rank.get(a.group)) - Number(rank.get(b.group))).map(({ row }) => row);
}

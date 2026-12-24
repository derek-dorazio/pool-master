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

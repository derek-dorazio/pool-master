import { SlotKind } from '../enums';
import { displayString, enumLabel } from './display-strings';

/** The three facts a slot's on-screen name is read from. */
export type SlotLabelSource = {
  readonly name: string | null;
  readonly slotKind: SlotKind;
  readonly weekNumber: number | null;
};

/**
 * What a slot is called on every screen that shows one (#2002, plan §1): its proper name, else the
 * word for its kind ("Week 14", "Semifinal"). The one copy of the rule, so no screen words a slot
 * its own way.
 */
export function slotLabel(slot: SlotLabelSource): string {
  if (slot.name !== null) return slot.name;
  return slot.slotKind === SlotKind.WEEK && slot.weekNumber !== null
    ? displayString('word.weekNumber', { n: slot.weekNumber })
    : enumLabel('SlotKind', slot.slotKind);
}

/**
 * What a Season slot is called where it may be a test slot (QA only, #2696): its name as
 * `slotLabel` gives it, with its label beside it ("Quarterfinal (cfp-2025-26)"), so two test
 * slots of one definition differ and the round they play still shows. A slot with no label is
 * named as every screen names it.
 */
export function testSlotName(slot: SlotLabelSource & { readonly label: string | null }): string {
  const name = slotLabel(slot);
  return slot.label === null ? name : displayString('word.testSlotLabel', { name, label: slot.label });
}

/** What one round is called from: its number, and the slot that names it where one does. */
export type RoundLabelSource = { readonly roundNumber: number; readonly slot: SlotLabelSource | null };

/** A round's name: its slot's, else "Round N". */
export function roundSourceLabel(round: RoundLabelSource): string {
  return round.slot === null ? displayString('word.roundNumber', { n: round.roundNumber }) : slotLabel(round.slot);
}

/**
 * What names each of an event's rounds (#2006), read from any of its rounds or games: the slot it
 * is played in, where it is the slot's only round. Rounds that share a slot (a golf tournament's
 * four) and a round number none of them carries have none. The facts the API sends where the words
 * are made by its reader (#4630).
 */
export function roundLabelSources(
  rounds: ReadonlyArray<{ readonly roundNumber: number; readonly slot: SlotLabelSource & { readonly seasonSlotId: string } }>,
): (roundNumber: number) => RoundLabelSource {
  const slotOf = new Map(rounds.map((round) => [round.roundNumber, round.slot]));
  const roundsPerSlot = new Map<string, number>();
  for (const slot of slotOf.values()) roundsPerSlot.set(slot.seasonSlotId, (roundsPerSlot.get(slot.seasonSlotId) ?? 0) + 1);
  return (roundNumber) => {
    const slot = slotOf.get(roundNumber);
    return {
      roundNumber,
      slot: slot === undefined || (roundsPerSlot.get(slot.seasonSlotId) ?? 0) > 1
        ? null
        : { name: slot.name, slotKind: slot.slotKind, weekNumber: slot.weekNumber },
    };
  };
}

/** What each of an event's rounds is called (`roundLabelSources`, in words). */
export function roundLabels(
  rounds: Parameters<typeof roundLabelSources>[0],
): (roundNumber: number) => string {
  const sourceOf = roundLabelSources(rounds);
  return (roundNumber) => roundSourceLabel(sourceOf(roundNumber));
}

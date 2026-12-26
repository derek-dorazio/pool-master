/**
 * What settlement saves of a pick and an entry (#3969): the settled values of a pick's outcome and
 * a survivor week's, and what decided a survivor week. A saved value is the settle step's alone;
 * a Re-settle of the slot writes it again, and no read works it out from the games' scores
 * (`domain-model-concepts.md` *settle*).
 */
import { PickOutcome, SurvivorWeekOutcome } from '@poolmaster/contract';

/** How a game pick settled: its outcome once decided. PENDING is never saved. */
export type SettledPickResult = Exclude<PickOutcome, typeof PickOutcome.PENDING>;

/** How a survivor week settled for an entry. PENDING is never saved. */
export type SettledSurvivorWeekOutcome = Exclude<SurvivorWeekOutcome, typeof SurvivorWeekOutcome.PENDING>;

/**
 * What decided a survivor week: PICK, the entry's pick (it won or lost, or its game was cancelled
 * or the pick voided, which the entry survives); NO_PICK, the week started with no submitted pick.
 */
export const SurvivorWeekCause = {
  PICK: 'PICK',
  NO_PICK: 'NO_PICK',
} as const;
export type SurvivorWeekCause = (typeof SurvivorWeekCause)[keyof typeof SurvivorWeekCause];

/**
 * A game pick as its slot's settle saved it: its result, and the points it earned (null where the
 * format gives a pick none). Don't use for: a pick still in play, whose outcome is worked out live.
 */
export interface SettledPick {
  result: SettledPickResult;
  points: number | null;
}

/** A pick's outcome as it is saved: null while it is still to be decided, which is never saved. */
export function settledPickResultOf(outcome: PickOutcome): SettledPickResult | null {
  return outcome === PickOutcome.PENDING ? null : outcome;
}

/** A survivor week's outcome as it is saved: null while it is still to be decided, which is never saved. */
export function settledSurvivorWeekOutcomeOf(outcome: SurvivorWeekOutcome): SettledSurvivorWeekOutcome | null {
  return outcome === SurvivorWeekOutcome.PENDING ? null : outcome;
}

/**
 * What settlement saves of a pick and an entry (#3969, #3970): the settled values of a pick's outcome and
 * a survivor week's, and what decided a survivor week. A saved value is the settle step's alone;
 * a Re-settle of the slot writes it again, and no read works it out from the games' scores
 * (`domain-model-concepts.md` *settle*).
 */
import { MatchSideOutcome, PickOutcome, type SurvivorWeekOutcome } from '@poolmaster/contract';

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
  /** The team the pick stood for when it settled: the picked team, or the team its play-in-fed seat held then. */
  sportEventParticipantId: string;
}

/** A pick's outcome as it is saved: null while it is still to be decided, which is never saved. */
export function settledPickResultOf(outcome: PickOutcome): SettledPickResult | null {
  return outcome === PickOutcome.PENDING ? null : outcome;
}

/**
 * How a straight-up pick's team came out of its game (#4368): as its pick settled, so a win
 * corrected to a loss or a tie since, or the reverse, shows only after a Re-settle. A settle saves a
 * tie and a loss alike (BUSTED), so the game says which of the two, and a correction between them
 * shows at once. A pick not settled is as its game stands. A PUSH is against a spread, which no
 * survivor pick is.
 */
export function settledSideOutcome(pick: PickOutcome, side: MatchSideOutcome): MatchSideOutcome {
  switch (pick) {
    case PickOutcome.CORRECT:
      return MatchSideOutcome.WON;
    case PickOutcome.BUSTED:
      return side === MatchSideOutcome.TIED ? side : MatchSideOutcome.LOST;
    case PickOutcome.PUSH:
    case PickOutcome.PENDING:
      return side;
  }
}

/**
 * How a roster pick settled in an event (#3970), by the contest's best-N counting rule: COUNTED,
 * its value is in the entry's total; DROPPED, it was scored but better picks filled the count;
 * NOT_SCORED, it had nothing to score in the event, whatever the cause. A pick not settled yet has none.
 */
export const RosterPickResult = {
  COUNTED: 'COUNTED',
  DROPPED: 'DROPPED',
  NOT_SCORED: 'NOT_SCORED',
} as const;
export type RosterPickResult = (typeof RosterPickResult)[keyof typeof RosterPickResult];

/**
 * A roster pick as its event's settle saves it: its result, and the value it was scored at under
 * the contest's scoring definition, which it has unless NOT_SCORED. An entry's COUNTED values add
 * up to its slot standing's total. Don't use for: a pick still in play, which the board works out live.
 */
export type SettledRosterPick =
  | { result: typeof RosterPickResult.COUNTED | typeof RosterPickResult.DROPPED; scoredValue: number }
  | { result: typeof RosterPickResult.NOT_SCORED; scoredValue: null };

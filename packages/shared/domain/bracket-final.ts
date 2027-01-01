import type { SportEventRoundMatchStructure } from './sport-catalog-types';
import { PickOutcome, SlotKind } from '@poolmaster/contract';
import { soleItem } from './list-picks';

/** What finding an event's final reads of each of its games: its slot and where its winner goes. */
export interface FinalCandidate {
  roundNumber: number;
  slot: { readonly seasonSlotId: string; readonly slotKind: SlotKind };
  /** Whether the game's winner moves on to another game. */
  advances: boolean;
}

/**
 * The rounds an event's final is played in (#2006): the round of its FINAL slot. An event played
 * in one slot with no FINAL kind (a tennis Slam's TOURNAMENT slot) has its final in its last round:
 * where its bracket's links end, the round of its one game whose winner goes nowhere; and on a fed
 * draw, whose links are never known (#3722), the last of the event's own rounds,
 * `eventRoundCount`, once the event plays more than one. Never the last round its games happen to
 * reach. Empty for games that form no bracket (a week of games, a one-round slate), for a one-slot
 * bracket whose links end in more than one game, and for unlinked games where the event's round
 * count is not known (`eventRoundCount` null: a bracket contest's own reads, which need links).
 */
export function finalRoundNumbers(games: readonly FinalCandidate[], eventRoundCount: number | null): Set<number> {
  const inFinalSlot = games.filter((game) => game.slot.slotKind === SlotKind.FINAL);
  if (inFinalSlot.length > 0) return new Set(inFinalSlot.map((game) => game.roundNumber));
  const slots = new Set(games.map((game) => game.slot.seasonSlotId));
  if (slots.size !== 1) return new Set();
  if (!games.some((game) => game.advances)) {
    return eventRoundCount !== null && eventRoundCount > 1 ? new Set([eventRoundCount]) : new Set();
  }
  const ends = games.filter((game) => !game.advances);
  return ends.length === 1 ? new Set(ends.map((game) => game.roundNumber)) : new Set();
}

/** `finalRoundNumbers` of an event's stored games. */
export function finalRoundsOfMatches(
  matches: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'roundNumber' | 'slot' | 'advancesToMatchId'>>,
  eventRoundCount: number | null,
): Set<number> {
  return finalRoundNumbers(matches.map((match) => ({ roundNumber: match.roundNumber, slot: match.slot, advances: match.advancesToMatchId !== null })), eventRoundCount);
}

/** The bracket's final, its one game of the final's round (#2006); null while that round has not one game. */
export function bracketFinal<Match extends Pick<SportEventRoundMatchStructure, 'roundNumber' | 'slot' | 'advancesToMatchId'>>(bracket: readonly Match[]): Match | null {
  // A bracket contest's: its final is where its links end (#3722).
  const finalRounds = finalRoundsOfMatches(bracket, null);
  return soleItem(bracket.filter((match) => finalRounds.has(match.roundNumber))) ?? null;
}

/**
 * Whether the champion an entry picked can no longer win the bracket (#4389): its pick of the final
 * is busted, which it is from the day its team loses, not only once the final is played. False for a
 * pick that shows no outcome yet (its bracket has not locked, or a preview).
 */
export function isChampionPickOut(finalPick: { outcome: PickOutcome | null }): boolean {
  return finalPick.outcome === PickOutcome.BUSTED;
}

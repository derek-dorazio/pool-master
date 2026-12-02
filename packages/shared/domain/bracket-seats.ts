import { compareByEnumOrder } from './enum-order';
import { SlotKind, SlotKindOrder, SlotPairing } from './enums';

/**
 * A postseason's bracket from its seats (#2182): one generic rule over the competition's ordered
 * knockout slots, never a league's own code. A slot's matches are its entrants halved, where its
 * entrants are the previous slot's winners plus the seeds seated on it (a bye is a seat on a later
 * slot). A FIXED slot's winners feed the next slot:
 * - half as many matches: matches 2n-1 and 2n feed match n, on sides 1 and 2;
 * - the same number: match n feeds match n, on the one side no seed holds.
 * A RESEEDED slot's winners are paired by seed after it, so its next slot is left unlinked. PLAY_IN
 * and THIRD_PLACE slots are never in the chain: a play-in's winners hold seeds, and a third-place
 * game takes the semifinal losers. A shape the rule cannot read is a problem, never a guess.
 */

/** One knockout slot of a postseason, as its definition says. */
export interface BracketSlot {
  slotId: string;
  slotKind: SlotKind;
  pairing: SlotPairing;
}

/** One seat: a seed of a group, where it starts (no match: it waits out a reseeded pairing), and the team holding it, if set. */
export interface BracketSeat {
  /** The seat row: a Season seat's id where the bracket is a Season's. */
  seatId: string;
  slotId: string;
  seedGroupId: string;
  seed: number;
  matchNumber: number | null;
  startingSideNumber: number | null;
  participantId: string | null;
}

/** One side of a bracket match: the seat that starts on it, or null for a side a winner fills. */
export interface BracketSeatedSide {
  sideNumber: number;
  seat: BracketSeat | null;
}

/** Where a match's winner goes: a match of the next slot, and its side. */
export interface BracketSeatAdvance {
  slotId: string;
  matchNumber: number;
  sideNumber: number;
}

/** One match of the bracket, numbered within its slot. */
export interface SeatedBracketMatch {
  slotId: string;
  matchNumber: number;
  sides: readonly [BracketSeatedSide, BracketSeatedSide];
  /** Null for the final, and for every match of a reseeded slot. */
  advancesTo: BracketSeatAdvance | null;
  /** The seed groups whose seats can reach the match, in id order: one names its region. */
  seedGroupIds: readonly string[];
}

/** A shape the rule cannot read (the bracket load raises a finding for it). */
const BracketShapeProblemKind = {
  /**
   * A slot's entrants are not even, or its match count is neither half nor the same as a FIXED
   * previous slot's. A seed seated on a slot that should halve the previous one counts as an
   * entrant, so it shows here.
   */
  NEITHER_RATIO: 'NEITHER_RATIO',
  /** A same-count slot's match without exactly one side a winner can fill. */
  SAME_COUNT_NOT_ONE_UNSEEDED: 'SAME_COUNT_NOT_ONE_UNSEEDED',
  /** A seat on a match number or side the slot does not have, or on a side another seat holds. */
  MATCH_NUMBER_INVALID: 'MATCH_NUMBER_INVALID',
  /** A seat with no match on a slot whose previous slot is FIXED: nothing would place it. */
  SEAT_WITHOUT_MATCH: 'SEAT_WITHOUT_MATCH',
  /** A first-round side no seat holds, which nothing fills. */
  SIDE_NEITHER_SEEDED_NOR_FED: 'SIDE_NEITHER_SEEDED_NOR_FED',
} as const;
export type BracketShapeProblemKind = (typeof BracketShapeProblemKind)[keyof typeof BracketShapeProblemKind];

export interface BracketShapeProblem {
  kind: BracketShapeProblemKind;
  slotId: string;
  matchNumber: number | null;
}

/** Slot kinds in the order a phase plays them. */
const byKind = compareByEnumOrder(SlotKindOrder);

/** The two side numbers of a bracket match. */
const SIDES = [1, 2] as const;

/** Whether a slot kind is in the chain of rounds the rule links. */
const IS_CHAIN_ROUND: Record<SlotKind, boolean> = {
  [SlotKind.WEEK]: false,
  [SlotKind.PLAY_IN]: false,
  [SlotKind.ROUND_OF_64]: true,
  [SlotKind.ROUND_OF_32]: true,
  [SlotKind.ROUND_OF_16]: true,
  [SlotKind.QUARTERFINAL]: true,
  [SlotKind.SEMIFINAL]: true,
  [SlotKind.THIRD_PLACE]: false,
  [SlotKind.FINAL]: true,
  [SlotKind.TOURNAMENT]: false,
};

function isChainRound(kind: SlotKind): boolean {
  return IS_CHAIN_ROUND[kind];
}

interface MutableMatch {
  slotId: string;
  matchNumber: number;
  sides: [BracketSeatedSide, BracketSeatedSide];
  advancesTo: BracketSeatAdvance | null;
  seedGroupIds: Set<string>;
}

/**
 * The bracket the seats make, every match from the first round to the final, and every problem
 * with its shape. The first problem in a slot stops the read there: the matches before it stand.
 */
export function bracketFromSeats(slots: readonly BracketSlot[], seats: readonly BracketSeat[]): { matches: SeatedBracketMatch[]; problems: BracketShapeProblem[] } {
  const chain = slots.filter((slot) => isChainRound(slot.slotKind)).sort((left, right) => byKind(left.slotKind, right.slotKind));
  const matches: MutableMatch[] = [];
  const problems: BracketShapeProblem[] = [];
  let previous: { slot: BracketSlot; matches: MutableMatch[] } | null = null;
  for (const slot of chain) {
    const here = seats.filter((seat) => seat.slotId === slot.slotId);
    const entrants = (previous?.matches.length ?? 0) + here.length;
    if (entrants === 0 || entrants % 2 !== 0) {
      problems.push({ kind: BracketShapeProblemKind.NEITHER_RATIO, slotId: slot.slotId, matchNumber: null });
      break;
    }
    const round: MutableMatch[] = Array.from({ length: entrants / 2 }, (_, index) => ({
      slotId: slot.slotId,
      matchNumber: index + 1,
      sides: [{ sideNumber: SIDES[0], seat: null }, { sideNumber: SIDES[1], seat: null }],
      advancesTo: null,
      seedGroupIds: new Set<string>(),
    }));
    const problem = seatOn(slot, round, here, previous?.slot.pairing === SlotPairing.FIXED) ?? (previous === null ? unfilledFirstRound(slot, round) : linkFrom(previous, slot, round));
    if (problem !== null) {
      problems.push(problem);
      break;
    }
    matches.push(...round);
    previous = { slot, matches: round };
  }
  return {
    matches: matches.map((match) => ({ ...match, seedGroupIds: [...match.seedGroupIds].sort((left, right) => left.localeCompare(right)) })),
    problems,
  };
}

/** Puts each seat with a match on its side; a problem for a match or side the slot lacks, a side taken twice, or a seat that nothing would place. */
function seatOn(slot: BracketSlot, round: MutableMatch[], seats: readonly BracketSeat[], afterFixed: boolean): BracketShapeProblem | null {
  for (const seat of seats) {
    if (seat.matchNumber === null || seat.startingSideNumber === null) {
      if (afterFixed) return { kind: BracketShapeProblemKind.SEAT_WITHOUT_MATCH, slotId: slot.slotId, matchNumber: null };
      continue;
    }
    const side = round.find((match) => match.matchNumber === seat.matchNumber)?.sides.find((each) => each.sideNumber === seat.startingSideNumber);
    if (side === undefined || side.seat !== null) return { kind: BracketShapeProblemKind.MATCH_NUMBER_INVALID, slotId: slot.slotId, matchNumber: seat.matchNumber };
    side.seat = seat;
    round[seat.matchNumber - 1].seedGroupIds.add(seat.seedGroupId);
  }
  return null;
}

/** The first round's every side holds a seat: nothing else fills it. */
function unfilledFirstRound(slot: BracketSlot, round: readonly MutableMatch[]): BracketShapeProblem | null {
  const open = round.find((match) => match.sides.some((side) => side.seat === null));
  return open === undefined ? null : { kind: BracketShapeProblemKind.SIDE_NEITHER_SEEDED_NOR_FED, slotId: slot.slotId, matchNumber: open.matchNumber };
}

/** Links a FIXED previous slot's winners into this slot; a RESEEDED one's stay unlinked. */
function linkFrom(previous: { slot: BracketSlot; matches: MutableMatch[] }, slot: BracketSlot, round: MutableMatch[]): BracketShapeProblem | null {
  if (previous.slot.pairing === SlotPairing.RESEEDED) return null;
  const feed = (from: MutableMatch, to: MutableMatch, sideNumber: number) => {
    from.advancesTo = { slotId: slot.slotId, matchNumber: to.matchNumber, sideNumber };
    for (const group of from.seedGroupIds) to.seedGroupIds.add(group);
  };
  if (previous.matches.length === round.length) {
    for (const [index, match] of round.entries()) {
      const open = match.sides.filter((side) => side.seat === null);
      if (open.length !== 1) return { kind: BracketShapeProblemKind.SAME_COUNT_NOT_ONE_UNSEEDED, slotId: slot.slotId, matchNumber: match.matchNumber };
      feed(previous.matches[index], match, open[0].sideNumber);
    }
    return null;
  }
  if (previous.matches.length === 2 * round.length) {
    for (const [index, match] of round.entries()) {
      feed(previous.matches[2 * index], match, SIDES[0]);
      feed(previous.matches[2 * index + 1], match, SIDES[1]);
    }
    return null;
  }
  return { kind: BracketShapeProblemKind.NEITHER_RATIO, slotId: slot.slotId, matchNumber: null };
}

/**
 * A seed group's name to show (10h.2f): its name this Season where the group takes one and the
 * Season has set it, else the group's own. The one reading of a group's name; nothing copies it.
 */
export function seedGroupNameOf(groupName: string, seasonName: string | null): string {
  return seasonName ?? groupName;
}

import { compareByEnumOrder } from './enum-order';
import { PlayInOutcome, SlotKind, SlotKindOrder, SlotPairing } from './enums';

/**
 * A postseason's bracket from its seats (#2182): one generic rule over the competition's ordered
 * knockout slots, never a league's own code. A slot's matches are its entrants halved, where its
 * entrants are the previous slot's winners plus the seeds seated on it (a bye is a seat on a later
 * slot). A FIXED slot's winners feed the next slot:
 * - half as many matches: matches 2n-1 and 2n feed match n, on sides 1 and 2;
 * - the same number: match n feeds match n, on the one side no seed holds.
 * A RESEEDED slot's winners are paired by seed after it, so its next slot is left unlinked. PLAY_IN
 * and THIRD_PLACE slots are never in the chain: a THIRD_PLACE slot's one match takes the semifinal
 * losers (#2353), semifinal n's loser on side n (`thirdPlaceLinksOf`), and a PLAY_IN slot's matches
 * are its seats' and the ones its links fill, each match's winner and loser going where the Season's
 * play-in links say (10h.2f.2, `addPlayIns`). A shape the rule cannot read is a problem, never a guess.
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
  /**
   * Null, with `seed`, on a PLAY_IN seat whose seed line changes every Season (the NCAA's First
   * Four): its team takes the seed of the seat its match's winner is linked to (`playInSeedOf`).
   * Null with a `seed` on a seat whose group the Season sets with its team, until it is set
   * (a World Cup third's, 10h.3a).
   */
  seedGroupId: string | null;
  seed: number | null;
  matchNumber: number | null;
  startingSideNumber: number | null;
  participantId: string | null;
  /**
   * When the team was set on the seat in the real world (10h.2d): the bracket's announcement. Null
   * while no team is set, or for one set before this was stored. The sides built from the seat take it.
   */
  teamSetAt: Date | null;
}

/**
 * The seed group that plays one match no seat and no link gives a group (#2749): a match of a slot
 * after a reseeded one that byes wait out (the NFL's Divisional and Conference Championship
 * matches). `slotId` is keyed as the seats' are.
 */
export interface MatchSeedGroup {
  slotId: string;
  matchNumber: number;
  seedGroupId: string;
}

/** What a play-in link's target is: a main-round seat, or a side of another match of its own play-in slot. */
export const PlayInLinkTargetKind = {
  SEAT: 'SEAT',
  SIDE: 'SIDE',
} as const;
export type PlayInLinkTargetKind = (typeof PlayInLinkTargetKind)[keyof typeof PlayInLinkTargetKind];

/** Where a play-in link sends its match's winner or loser. */
export type PlayInLinkTarget =
  | { kind: typeof PlayInLinkTargetKind.SEAT; seatId: string }
  | { kind: typeof PlayInLinkTargetKind.SIDE; matchNumber: number; sideNumber: number };

/**
 * One play-in link (10h.2f.2): where a PLAY_IN slot's match sends its winner or loser this Season.
 * `matchNumber` is the match's stored number within the slot, the key its seats use.
 */
export interface PlayInLink {
  slotId: string;
  matchNumber: number;
  outcome: PlayInOutcome;
  target: PlayInLinkTarget;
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
  /** The third-place match a semifinal's loser goes to (#2353), or a play-in loser's next match (10h.2f.2); null for every other match. */
  loserAdvancesTo: BracketSeatAdvance | null;
  /** The seed groups whose seats can reach the match, in id order: one names its region. */
  seedGroupIds: readonly string[];
}

/** A shape the rule cannot read (the bracket load raises a finding for it). */
export const BracketShapeProblemKind = {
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
  /** A main-round seat with no seed line (no group and seed): only a PLAY_IN slot's seats go without one (10h.2f.2). */
  SEAT_WITHOUT_SEED_LINE: 'SEAT_WITHOUT_SEED_LINE',
  /** A first-round side no seat holds, which nothing fills. */
  SIDE_NEITHER_SEEDED_NOR_FED: 'SIDE_NEITHER_SEEDED_NOR_FED',
  /**
   * A competition with a third-place slot whose bracket is not exactly two semifinal matches,
   * numbered 1 and 2, and one third-place match (#2353): nothing tells whose loser goes where.
   */
  THIRD_PLACE_SHAPE: 'THIRD_PLACE_SHAPE',
  /**
   * A play-in link whose source match the play-in slot does not have, whose target seat is not a
   * main-round seat with a match, or whose target side is not an open side of another of the
   * slot's matches (10h.2f.2). The link route refuses each; this is a stored row that went stale.
   */
  PLAY_IN_LINK_INVALID: 'PLAY_IN_LINK_INVALID',
  /**
   * A match's seed group row (#2749) that names a group other than the one its seats or links give
   * it, or a match number the slot does not have: the definition went stale.
   */
  MATCH_GROUP_CONFLICT: 'MATCH_GROUP_CONFLICT',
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

/** Whether a slot kind's match is played by the semifinals' losers (#2353): third place, never a further round. */
const PLAYED_BY_LOSERS: Record<SlotKind, boolean> = {
  [SlotKind.WEEK]: false,
  [SlotKind.PLAY_IN]: false,
  [SlotKind.ROUND_OF_64]: false,
  [SlotKind.ROUND_OF_32]: false,
  [SlotKind.ROUND_OF_16]: false,
  [SlotKind.QUARTERFINAL]: false,
  [SlotKind.SEMIFINAL]: false,
  [SlotKind.THIRD_PLACE]: true,
  [SlotKind.FINAL]: false,
  [SlotKind.TOURNAMENT]: false,
};

/** Whether a slot kind's matches send their losers on to a third-place match (#2353). */
const SENDS_LOSERS_ON: Record<SlotKind, boolean> = {
  [SlotKind.WEEK]: false,
  [SlotKind.PLAY_IN]: false,
  [SlotKind.ROUND_OF_64]: false,
  [SlotKind.ROUND_OF_32]: false,
  [SlotKind.ROUND_OF_16]: false,
  [SlotKind.QUARTERFINAL]: false,
  [SlotKind.SEMIFINAL]: true,
  [SlotKind.THIRD_PLACE]: false,
  [SlotKind.FINAL]: false,
  [SlotKind.TOURNAMENT]: false,
};

/** One match of a bracket by its slot and number, as the third-place rule reads it. */
export interface BracketMatchPlace {
  slotId: string;
  matchNumber: number;
}

/** A semifinal and where its loser goes. */
export interface ThirdPlaceLink {
  from: BracketMatchPlace;
  to: BracketSeatAdvance;
}

/**
 * Where the semifinals' losers go (#2353), from the slot definitions: when the competition has a
 * THIRD_PLACE slot, semifinal n's loser fills side n of its one match. Null for a competition with
 * no THIRD_PLACE slot. Any other shape than exactly two SEMIFINAL matches, numbered 1 and 2, and
 * one third-place match links nothing and is a THIRD_PLACE_SHAPE problem. The one rule every
 * bracket load applies: the seated load now, and the fed load in 10h.2g.2.
 */
function thirdPlaceLinksOf(slots: readonly BracketSlot[], matches: readonly BracketMatchPlace[]): { links: ThirdPlaceLink[] } | { problem: BracketShapeProblem } | null {
  const thirdSlotIds = new Set(slots.filter((slot) => PLAYED_BY_LOSERS[slot.slotKind]).map((slot) => slot.slotId));
  if (thirdSlotIds.size === 0) return null;
  const semiSlotIds = new Set(slots.filter((slot) => SENDS_LOSERS_ON[slot.slotKind]).map((slot) => slot.slotId));
  const semis = matches.filter((match) => semiSlotIds.has(match.slotId)).sort((left, right) => left.matchNumber - right.matchNumber);
  const thirds = matches.filter((match) => thirdSlotIds.has(match.slotId));
  const [third] = thirds;
  const fits = thirdSlotIds.size === 1 && thirds.length === 1 && semis.map((semi) => semi.matchNumber).join() === SIDES.join();
  if (!fits) return { problem: { kind: BracketShapeProblemKind.THIRD_PLACE_SHAPE, slotId: [...thirdSlotIds].sort()[0], matchNumber: null } };
  return { links: semis.map((semi) => ({ from: { slotId: semi.slotId, matchNumber: semi.matchNumber }, to: { slotId: third.slotId, matchNumber: third.matchNumber, sideNumber: semi.matchNumber } })) };
}

/**
 * Whether a slot's match is played by the semifinals' losers (#2353): its winner is neither
 * champion nor through to a further round, so standings and "rounds reached" pass it by.
 */
export function isPlayedByLosers(kind: SlotKind): boolean {
  return PLAYED_BY_LOSERS[kind];
}

interface MutableMatch {
  slotId: string;
  matchNumber: number;
  sides: [BracketSeatedSide, BracketSeatedSide];
  advancesTo: BracketSeatAdvance | null;
  loserAdvancesTo: BracketSeatAdvance | null;
  seedGroupIds: Set<string>;
}

/**
 * The bracket the seats make, every match from the first round to the final, and every problem
 * with its shape. The first problem in a slot stops the read there: the matches before it stand.
 */
export function bracketFromSeats(
  slots: readonly BracketSlot[],
  seats: readonly BracketSeat[],
  links: readonly PlayInLink[] = [],
  matchGroups: readonly MatchSeedGroup[] = [],
): { matches: SeatedBracketMatch[]; problems: BracketShapeProblem[] } {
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
      loserAdvancesTo: null,
      seedGroupIds: new Set<string>(),
    }));
    const problem = seatOn(slot, round, here, previous?.slot.pairing === SlotPairing.FIXED)
      ?? (previous === null ? unfilledFirstRound(slot, round) : linkFrom(previous, slot, round))
      ?? groupMatches(slot, round, matchGroups);
    if (problem !== null) {
      problems.push(problem);
      break;
    }
    matches.push(...round);
    previous = { slot, matches: round };
  }
  if (problems.length === 0) {
    const problem = linkThirdPlace(slots, matches) ?? addPlayIns(slots, seats, links, matches);
    if (problem !== null) problems.push(problem);
  }
  return {
    matches: matches.map((match) => ({ ...match, seedGroupIds: [...match.seedGroupIds].sort((left, right) => left.localeCompare(right)) })),
    problems,
  };
}

/**
 * Adds a THIRD_PLACE slot's one match, its sides the semifinals' losers by the third-place rule
 * (#2353), and links each semifinal's loser to it; a problem for a shape the rule cannot read.
 */
function linkThirdPlace(slots: readonly BracketSlot[], matches: MutableMatch[]): BracketShapeProblem | null {
  const thirdSlots = slots.filter((slot) => PLAYED_BY_LOSERS[slot.slotKind]);
  const thirdPlace: MutableMatch[] = thirdSlots.map((slot) => ({
    slotId: slot.slotId,
    matchNumber: 1,
    sides: [{ sideNumber: SIDES[0], seat: null }, { sideNumber: SIDES[1], seat: null }],
    advancesTo: null,
    loserAdvancesTo: null,
    seedGroupIds: new Set<string>(),
  }));
  const result = thirdPlaceLinksOf(slots, [...matches, ...thirdPlace]);
  if (result === null) return null;
  if ('problem' in result) return result.problem;
  for (const { from, to } of result.links) {
    const semi = matches.find((match) => match.slotId === from.slotId && match.matchNumber === from.matchNumber);
    const third = thirdPlace.find((match) => match.slotId === to.slotId && match.matchNumber === to.matchNumber);
    if (semi === undefined || third === undefined) continue;
    semi.loserAdvancesTo = to;
    for (const group of semi.seedGroupIds) third.seedGroupIds.add(group);
  }
  matches.push(...thirdPlace);
  return null;
}

/**
 * Whether a seat waits out a reseeded slot's pairing (a bye, the NFL's 1 seeds): it starts on no
 * match, so the reseed places its team once the round before is played. The one reading of that
 * rule, for the seated bracket and for who enters a reseeded round on a bye (`reseededByes`).
 */
function waitsOutReseed(seat: Pick<BracketSeat, 'matchNumber' | 'startingSideNumber'>): boolean {
  return seatStartOf(seat) === null;
}

/** The match and side a seat starts on, or null for a seat that waits out a reseeded pairing. */
function seatStartOf(seat: Pick<BracketSeat, 'matchNumber' | 'startingSideNumber'>): { matchNumber: number; sideNumber: number } | null {
  return seat.matchNumber === null || seat.startingSideNumber === null ? null : { matchNumber: seat.matchNumber, sideNumber: seat.startingSideNumber };
}

/** One team entering a reseeded slot on a bye: its seat, team, seed and group (#2749). */
export interface ReseededBye {
  seatId: string;
  slotId: string;
  participantId: string;
  seedGroupId: string | null;
  seed: number | null;
}

/**
 * The teams that enter a knockout slot on a bye (#2749): each seated team whose seat waits out the
 * slot's reseeded pairing (`waitsOutReseed`). The bracket never names them on a side, since the
 * reseed places them; every reader of who enters a reseeded round reads them here.
 */
export function reseededByes(slots: readonly BracketSlot[], seats: readonly BracketSeat[]): ReseededBye[] {
  const chain = new Set(slots.filter((slot) => isChainRound(slot.slotKind)).map((slot) => slot.slotId));
  return seats.flatMap((seat) => (chain.has(seat.slotId) && waitsOutReseed(seat) && seat.participantId !== null
    ? [{ seatId: seat.seatId, slotId: seat.slotId, participantId: seat.participantId, seedGroupId: seat.seedGroupId, seed: seat.seed }]
    : []));
}

/**
 * Gives each of the slot's matches its seed group row (#2749), for a match no seat or link gave a
 * group; a problem for a row past the slot's matches or naming another group than its seats' or links'.
 */
function groupMatches(slot: BracketSlot, round: MutableMatch[], matchGroups: readonly MatchSeedGroup[]): BracketShapeProblem | null {
  for (const row of matchGroups.filter((each) => each.slotId === slot.slotId)) {
    const match = round.find((each) => each.matchNumber === row.matchNumber);
    if (match === undefined || (match.seedGroupIds.size > 0 && !match.seedGroupIds.has(row.seedGroupId))) {
      return { kind: BracketShapeProblemKind.MATCH_GROUP_CONFLICT, slotId: slot.slotId, matchNumber: row.matchNumber };
    }
    match.seedGroupIds.add(row.seedGroupId);
  }
  return null;
}

/** Puts each seat with a match on its side; a problem for a seat with no seed line, a match or side the slot lacks, a side taken twice, or a seat that nothing would place. */
function seatOn(slot: BracketSlot, round: MutableMatch[], seats: readonly BracketSeat[], afterFixed: boolean): BracketShapeProblem | null {
  for (const seat of seats) {
    if (seat.seed === null) return { kind: BracketShapeProblemKind.SEAT_WITHOUT_SEED_LINE, slotId: slot.slotId, matchNumber: seat.matchNumber };
    const start = seatStartOf(seat);
    if (start === null) {
      if (afterFixed) return { kind: BracketShapeProblemKind.SEAT_WITHOUT_MATCH, slotId: slot.slotId, matchNumber: null };
      continue;
    }
    const side = round.find((match) => match.matchNumber === start.matchNumber)?.sides.find((each) => each.sideNumber === start.sideNumber);
    if (side === undefined || side.seat !== null) return { kind: BracketShapeProblemKind.MATCH_NUMBER_INVALID, slotId: slot.slotId, matchNumber: start.matchNumber };
    side.seat = seat;
    if (seat.seedGroupId !== null) round[start.matchNumber - 1].seedGroupIds.add(seat.seedGroupId);
  }
  return null;
}

/** The first round's every side holds a seat: nothing else fills it. */
function unfilledFirstRound(slot: BracketSlot, round: readonly MutableMatch[]): BracketShapeProblem | null {
  const open = round.find((match) => match.sides.some((side) => side.seat === null));
  return open === undefined ? null : { kind: BracketShapeProblemKind.SIDE_NEITHER_SEEDED_NOR_FED, slotId: slot.slotId, matchNumber: open.matchNumber };
}

/**
 * Whether a slot's winners meet in the next slot by reseeding (#1926): its pairing says how its
 * winners are paired after it, so a RESEEDED slot leaves the next slot unlinked and the next slot's
 * games are placed by seed. The one reading of `SlotPairing`, for the seated bracket's links and
 * for which rounds are reseeded.
 */
export function reseedsNextSlot(slot: { pairing: SlotPairing }): boolean {
  return slot.pairing === SlotPairing.RESEEDED;
}

/** Links a FIXED previous slot's winners into this slot; a RESEEDED one's stay unlinked. */
function linkFrom(previous: { slot: BracketSlot; matches: MutableMatch[] }, slot: BracketSlot, round: MutableMatch[]): BracketShapeProblem | null {
  if (reseedsNextSlot(previous.slot)) return null;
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
 * Adds each PLAY_IN slot's matches (10h.2f.2): every match a seat starts in or a link's side target
 * names, its seated sides from the seats, and each match's winner and loser sent where the Season's
 * links say: a WINNER link to a seat onto the main-round match and side the seat starts on, a link to
 * a side onto that side of the slot's other match. A slot with no seats and no links adds nothing. A
 * side neither seated nor filled by a link, or a link the slot cannot read, is a problem.
 */
function addPlayIns(slots: readonly BracketSlot[], seats: readonly BracketSeat[], links: readonly PlayInLink[], matches: MutableMatch[]): BracketShapeProblem | null {
  const placed = new Map(matches.map((match) => [match.slotId, match]));
  const mainMatchOf = (slotId: string, matchNumber: number) => matches.find((match) => match.slotId === slotId && match.matchNumber === matchNumber);
  for (const slot of slots.filter((each) => each.slotKind === SlotKind.PLAY_IN)) {
    const here = seats.filter((seat) => seat.slotId === slot.slotId);
    const slotLinks = links.filter((link) => link.slotId === slot.slotId);
    const sideTargets = slotLinks.flatMap((link) => (link.target.kind === PlayInLinkTargetKind.SIDE ? [link.target] : []));
    const numbers = [...new Set([...here.flatMap((seat) => (seat.matchNumber === null ? [] : [seat.matchNumber])), ...sideTargets.map((target) => target.matchNumber)])].sort((left, right) => left - right);
    if (numbers.length === 0) continue;
    const round: MutableMatch[] = numbers.map((matchNumber) => ({
      slotId: slot.slotId,
      matchNumber,
      sides: [{ sideNumber: SIDES[0], seat: null }, { sideNumber: SIDES[1], seat: null }],
      advancesTo: null,
      loserAdvancesTo: null,
      seedGroupIds: new Set<string>(),
    }));
    const matchOf = (matchNumber: number) => round.find((match) => match.matchNumber === matchNumber);
    for (const seat of here) {
      const side = seat.matchNumber === null ? undefined : matchOf(seat.matchNumber)?.sides.find((each) => each.sideNumber === seat.startingSideNumber);
      if (side === undefined) return { kind: BracketShapeProblemKind.SEAT_WITHOUT_MATCH, slotId: slot.slotId, matchNumber: seat.matchNumber };
      if (side.seat !== null) return { kind: BracketShapeProblemKind.MATCH_NUMBER_INVALID, slotId: slot.slotId, matchNumber: seat.matchNumber };
      side.seat = seat;
      if (seat.seedGroupId !== null) matchOf(seat.matchNumber ?? 0)?.seedGroupIds.add(seat.seedGroupId);
    }
    for (const link of slotLinks) {
      const from = matchOf(link.matchNumber);
      const to = from === undefined ? null : playInTarget(link, slot.slotId, seats, mainMatchOf, matchOf);
      if (from === undefined || to === null) return { kind: BracketShapeProblemKind.PLAY_IN_LINK_INVALID, slotId: slot.slotId, matchNumber: link.matchNumber };
      if (link.outcome === PlayInOutcome.WINNER) from.advancesTo = to;
      else from.loserAdvancesTo = to;
    }
    const filled = (matchNumber: number, sideNumber: number) => sideTargets.some((target) => target.matchNumber === matchNumber && target.sideNumber === sideNumber);
    const open = round.find((match) => match.sides.some((side) => side.seat === null && !filled(match.matchNumber, side.sideNumber)));
    if (open !== undefined) return { kind: BracketShapeProblemKind.SIDE_NEITHER_SEEDED_NOR_FED, slotId: slot.slotId, matchNumber: open.matchNumber };
    if (placed.has(slot.slotId)) return { kind: BracketShapeProblemKind.MATCH_NUMBER_INVALID, slotId: slot.slotId, matchNumber: null };
    matches.push(...round);
  }
  return null;
}

/**
 * Where a play-in link sends its match's result in the bracket: the main-round match and side its
 * target seat starts on, or the open side of another of the slot's matches; null for a target the
 * bracket cannot place (a seat on a PLAY_IN slot or with no match, a LOSER link to a seat, a seated side).
 */
function playInTarget(
  link: PlayInLink,
  slotId: string,
  seats: readonly BracketSeat[],
  mainMatchOf: (slotId: string, matchNumber: number) => MutableMatch | undefined,
  matchOf: (matchNumber: number) => MutableMatch | undefined,
): BracketSeatAdvance | null {
  const { target } = link;
  if (target.kind === PlayInLinkTargetKind.SEAT) {
    const seat = seats.find((each) => each.seatId === target.seatId);
    if (link.outcome !== PlayInOutcome.WINNER || seat === undefined || seat.matchNumber === null || seat.startingSideNumber === null) return null;
    return mainMatchOf(seat.slotId, seat.matchNumber) === undefined ? null : { slotId: seat.slotId, matchNumber: seat.matchNumber, sideNumber: seat.startingSideNumber };
  }
  const side = matchOf(target.matchNumber)?.sides.find((each) => each.sideNumber === target.sideNumber);
  if (target.matchNumber === link.matchNumber || side === undefined || side.seat !== null) return null;
  return { slotId, matchNumber: target.matchNumber, sideNumber: target.sideNumber };
}

/**
 * The seed a PLAY_IN seat's team plays the main bracket with (10h.2f.2): the seat's own seed, or for
 * a seat with no seed line (the NCAA's First Four), the seed of the main-round seat its match's
 * winner is linked to, following WINNER links through the slot's other matches; null while no link
 * reaches a seat. The one reading of a First Four team's seed.
 */
export function playInSeedOf(seat: Pick<BracketSeat, 'slotId' | 'seed' | 'matchNumber'>, seats: ReadonlyArray<Pick<BracketSeat, 'seatId' | 'seed'>>, links: readonly PlayInLink[]): number | null {
  if (seat.seed !== null) return seat.seed;
  const seen = new Set<number>();
  let matchNumber = seat.matchNumber;
  while (matchNumber !== null && !seen.has(matchNumber)) {
    seen.add(matchNumber);
    const from = matchNumber;
    const link = links.find((each) => each.slotId === seat.slotId && each.matchNumber === from && each.outcome === PlayInOutcome.WINNER);
    if (link === undefined) return null;
    const { target } = link;
    if (target.kind === PlayInLinkTargetKind.SEAT) return seats.find((each) => each.seatId === target.seatId)?.seed ?? null;
    matchNumber = target.matchNumber;
  }
  return null;
}

/** A seat as the release rule reads it: where it starts, its seed line, and whether a team holds it. */
export type ReleaseSeat = Pick<BracketSeat, 'seatId' | 'slotId' | 'seedGroupId' | 'seed' | 'matchNumber' | 'startingSideNumber' | 'participantId'>;

/**
 * How many of an event's seats hold its release (#2182, 10h.2f.2): every seat with no team, except a
 * main-round seat a ready play-in fills (`readyPlayInFedSeatIds`), which waits for the play-in to be
 * played; and every seat with a seed but no group yet (10h.3a), whose group the Season sets with its
 * team (a World Cup third's). The one count the BRACKET_SEATS_EMPTY finding and the SEATS_FILLED
 * ready check read.
 */
export function seatsHoldingRelease(seats: readonly ReleaseSeat[], links: readonly PlayInLink[]): number {
  const ready = readyPlayInFedSeatIds(seats, links);
  return seats.filter((seat) => (seat.participantId === null && !ready.has(seat.seatId)) || (seat.seed !== null && seat.seedGroupId === null)).length;
}

/**
 * The play-in seats behind a main-round seat a WINNER link targets (10h.2f.2), from one walk of the
 * links: the seats of the link's match, and of every match whose winner or loser a side link sends
 * into it, however deep (the NBA's game C takes game A's loser and game B's winner). `complete`
 * says every side on the way is a seat or a linked side. Null for a seat no link targets.
 */
export function playInSeatsFeeding<Seat extends Pick<ReleaseSeat, 'seatId' | 'slotId' | 'matchNumber' | 'startingSideNumber'>>(
  seatId: string,
  seats: readonly Seat[],
  links: readonly PlayInLink[],
): { seats: Seat[]; complete: boolean } | null {
  const link = links.find((each) => each.outcome === PlayInOutcome.WINNER && each.target.kind === PlayInLinkTargetKind.SEAT && each.target.seatId === seatId);
  if (link === undefined) return null;
  const found: Seat[] = [];
  let complete = true;
  const walk = (matchNumber: number, seen: ReadonlySet<number>): void => {
    for (const sideNumber of SIDES) {
      const seat = seats.find((each) => each.slotId === link.slotId && each.matchNumber === matchNumber && each.startingSideNumber === sideNumber);
      if (seat !== undefined) {
        found.push(seat);
        continue;
      }
      const feeder = links.find((each) => each.slotId === link.slotId && each.target.kind === PlayInLinkTargetKind.SIDE && each.target.matchNumber === matchNumber && each.target.sideNumber === sideNumber);
      if (feeder === undefined || seen.has(feeder.matchNumber)) complete = false;
      else walk(feeder.matchNumber, new Set([...seen, feeder.matchNumber]));
    }
  };
  walk(link.matchNumber, new Set([link.matchNumber]));
  return { seats: found, complete };
}

/**
 * The main-round seats a link correction re-points (10h.2f.2): each seat a WINNER link reaches
 * before or after whose play-in seats behind it (`playInSeatsFeeding`) are not the same set. A
 * pick of such a seat was made for other teams, so it is voided (PLAY_IN_LINK_CHANGED).
 */
export function seatsRefedBy(
  seats: readonly Pick<ReleaseSeat, 'seatId' | 'slotId' | 'matchNumber' | 'startingSideNumber'>[],
  before: readonly PlayInLink[],
  after: readonly PlayInLink[],
): string[] {
  const fedSeatIds = new Set([...before, ...after].flatMap((link) => (link.outcome === PlayInOutcome.WINNER && link.target.kind === PlayInLinkTargetKind.SEAT ? [link.target.seatId] : [])));
  const behind = (seatId: string, links: readonly PlayInLink[]) => new Set((playInSeatsFeeding(seatId, seats, links)?.seats ?? []).map((seat) => seat.seatId));
  return [...fedSeatIds].filter((seatId) => {
    const was = behind(seatId, before);
    const now = behind(seatId, after);
    return was.size !== now.size || [...was].some((each) => !now.has(each));
  });
}

/**
 * The main-round seats a play-in fills (10h.2f.2) that are ready to wait for it: every play-in
 * seat behind it (`playInSeatsFeeding`) holds a team, so release need not wait for the play-in to
 * be played. A seat a link targets but whose play-in teams are not all seated is not ready, and
 * holds release as any empty seat does.
 */
function readyPlayInFedSeatIds(seats: readonly ReleaseSeat[], links: readonly PlayInLink[]): Set<string> {
  const ready = new Set<string>();
  for (const link of links) {
    if (link.outcome !== PlayInOutcome.WINNER || link.target.kind !== PlayInLinkTargetKind.SEAT) continue;
    const behind = playInSeatsFeeding(link.target.seatId, seats, links);
    if (behind !== null && behind.complete && behind.seats.every((seat) => seat.participantId !== null)) ready.add(link.target.seatId);
  }
  return ready;
}

/**
 * A seed group's name to show (10h.2f): its name this Season where the group takes one and the
 * Season has set it, else the group's own. The one reading of a group's name; nothing copies it.
 */
export function seedGroupNameOf(groupName: string, seasonName: string | null): string {
  return seasonName ?? groupName;
}

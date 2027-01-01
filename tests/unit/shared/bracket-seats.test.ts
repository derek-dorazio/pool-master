/**
 * A postseason's bracket from its seats (#2182): the generic advancement rule over the ordered
 * knockout slots, with each bracket shape a league publishes, and a problem for every shape the
 * rule cannot read.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, PlayInOutcome, playInSeatsFeeding, playInSeedOf, seatsHoldingRelease, seatsRefedBy, SlotKind, SlotPairing, type BracketSeat, type BracketSlot, type PlayInLink, type SeatedBracketMatch } from '@poolmaster/shared/domain';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

const FIXED = SlotPairing.FIXED;
const RESEEDED = SlotPairing.RESEEDED;

function slot(slotId: string, slotKind: SlotKind, pairing: SlotPairing = FIXED): BracketSlot {
  return { slotId, kindDefinition: kindDefinitionOf(slotKind), pairing };
}

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number | null, startingSideNumber: number | null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId: null, teamSetAt: null };
}

/** An unseeded seat (#3695): a match place with no seed and no group, whose team each Season's bracket names. */
function unseeded(slotId: string, matchNumber: number | null, startingSideNumber: number | null): BracketSeat {
  return { seatId: `${slotId}-unseeded-${String(matchNumber)}-${String(startingSideNumber)}`, slotId, seedGroupId: null, seed: null, matchNumber, startingSideNumber, participantId: null, teamSetAt: null };
}

function itemOf<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`No item ${String(index)}.`);
  return item;
}

/** A first round of `group` seeded by pairs, match n holding `pairs[n - 1]` (better seed on side 1), from match `first`. */
function pairs(slotId: string, group: string, seeds: ReadonlyArray<readonly [number, number]>, first = 1): BracketSeat[] {
  return seeds.flatMap(([top, bottom], index) => [seat(slotId, group, top, first + index, 1), seat(slotId, group, bottom, first + index, 2)]);
}

/** Each match as `slot#n -> slot#n/side` (or `-> final`/`-> unlinked`), with its seeds `group:seed` by side or `_` for a fed side. */
function described(matches: readonly SeatedBracketMatch[]): string[] {
  return matches.map((match) => {
    const sides = match.sides.map((side) => (side.seat === null ? '_' : side.seat.seed === null ? 'unseeded' : `${side.seat.seedGroupId}:${String(side.seat.seed)}`)).join(' v ');
    const to = match.advancesTo === null ? 'none' : `${match.advancesTo.slotId}#${String(match.advancesTo.matchNumber)}/${String(match.advancesTo.sideNumber)}`;
    const loserTo = match.loserAdvancesTo === null ? '' : `, loser -> ${match.loserAdvancesTo.slotId}#${String(match.loserAdvancesTo.matchNumber)}/${String(match.loserAdvancesTo.sideNumber)}`;
    return `${match.slotId}#${String(match.matchNumber)} ${sides} -> ${to}${loserTo}`;
  });
}

const EIGHT = [[1, 8], [4, 5], [3, 6], [2, 7]] as const;

describe('bracketFromSeats', () => {
  it('halves a conference bracket round by round, two adjacent matches feeding the next one on sides 1 and 2, to a final that goes nowhere', () => {
    const slots = [slot('R1', SlotKind.ROUND_OF_16), slot('R2', SlotKind.QUARTERFINAL), slot('CF', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)];
    const { matches, problems } = bracketFromSeats(slots, [...pairs('R1', 'EAST', EIGHT), ...pairs('R1', 'WEST', EIGHT, 5)]);

    expect(problems).toEqual([]);
    expect(described(matches).filter((line) => !line.startsWith('R1'))).toEqual([
      'R2#1 _ v _ -> CF#1/1', 'R2#2 _ v _ -> CF#1/2', 'R2#3 _ v _ -> CF#2/1', 'R2#4 _ v _ -> CF#2/2',
      'CF#1 _ v _ -> F#1/1', 'CF#2 _ v _ -> F#1/2',
      'F#1 _ v _ -> none',
    ]);
    expect(described(matches).slice(0, 2)).toEqual(['R1#1 EAST:1 v EAST:8 -> R2#1/1', 'R1#2 EAST:4 v EAST:5 -> R2#1/2']);
    expect(matches.find((match) => match.slotId === 'CF' && match.matchNumber === 2)?.seedGroupIds).toEqual(['WEST']);
    expect(matches.find((match) => match.slotId === 'F')?.seedGroupIds).toEqual(['EAST', 'WEST']);
  });

  it('feeds a bye round of the same size match for match, each winner on the one side no seed holds', () => {
    const slots = [slot('WC', SlotKind.ROUND_OF_16), slot('DS', SlotKind.QUARTERFINAL), slot('LCS', SlotKind.SEMIFINAL), slot('WS', SlotKind.FINAL)];
    const seats = [
      ...pairs('WC', 'AL', [[4, 5], [3, 6]]), ...pairs('WC', 'NL', [[4, 5], [3, 6]], 3),
      seat('DS', 'AL', 1, 1, 1), seat('DS', 'AL', 2, 2, 1), seat('DS', 'NL', 1, 3, 1), seat('DS', 'NL', 2, 4, 1),
    ];

    const { matches, problems } = bracketFromSeats(slots, seats);

    expect(problems).toEqual([]);
    expect(described(matches)).toEqual([
      'WC#1 AL:4 v AL:5 -> DS#1/2', 'WC#2 AL:3 v AL:6 -> DS#2/2', 'WC#3 NL:4 v NL:5 -> DS#3/2', 'WC#4 NL:3 v NL:6 -> DS#4/2',
      'DS#1 AL:1 v _ -> LCS#1/1', 'DS#2 AL:2 v _ -> LCS#1/2', 'DS#3 NL:1 v _ -> LCS#2/1', 'DS#4 NL:2 v _ -> LCS#2/2',
      'LCS#1 _ v _ -> WS#1/1', 'LCS#2 _ v _ -> WS#1/2',
      'WS#1 _ v _ -> none',
    ]);
  });

  it('feeds a bye round from a first round of unseeded places, each seed meeting a first-round winner, as a 48-team tournament with 16 seeds plays (#3695)', () => {
    const slots = [slot('R1', SlotKind.ROUND_OF_64), slot('R2', SlotKind.ROUND_OF_32), slot('R3', SlotKind.ROUND_OF_16), slot('F', SlotKind.FINAL)];
    const seats = [
      unseeded('R1', 1, 1), unseeded('R1', 1, 2), unseeded('R1', 2, 1), unseeded('R1', 2, 2),
      unseeded('R1', 3, 1), unseeded('R1', 3, 2), unseeded('R1', 4, 1), unseeded('R1', 4, 2),
      seat('R2', 'N', 1, 1, 1), seat('R2', 'N', 4, 2, 1), seat('R2', 'N', 3, 3, 1), seat('R2', 'N', 2, 4, 1),
    ];

    const { matches, problems } = bracketFromSeats(slots, seats);

    expect(problems).toEqual([]);
    expect(described(matches)).toEqual([
      'R1#1 unseeded v unseeded -> R2#1/2', 'R1#2 unseeded v unseeded -> R2#2/2', 'R1#3 unseeded v unseeded -> R2#3/2', 'R1#4 unseeded v unseeded -> R2#4/2',
      'R2#1 N:1 v _ -> R3#1/1', 'R2#2 N:4 v _ -> R3#1/2', 'R2#3 N:3 v _ -> R3#2/1', 'R2#4 N:2 v _ -> R3#2/2',
      'R3#1 _ v _ -> F#1/1', 'R3#2 _ v _ -> F#1/2',
      'F#1 _ v _ -> none',
    ]);
  });

  it('sends a play-in winner to an unseeded main-round place opposite a seed, which plays on unseeded (#3695)', () => {
    const slots = [slot('FR', SlotKind.PLAY_IN), slot('QF', SlotKind.QUARTERFINAL), slot('F', SlotKind.FINAL)];
    const place = unseeded('QF', 1, 2);
    const links = [toSeat('FR', 1, PlayInOutcome.WINNER, place.seatId)];
    const seats = [lineless('FR', 1, 1, 'p1'), lineless('FR', 1, 2, 'p2'), seat('QF', 'N', 1, 1, 1), place, seat('QF', 'N', 2, 2, 1), seat('QF', 'N', 3, 2, 2)];

    const { matches, problems } = bracketFromSeats(slots, seats, links);

    expect(problems).toEqual([]);
    expect(described(matches)).toEqual(['QF#1 N:1 v unseeded -> F#1/1', 'QF#2 N:2 v N:3 -> F#1/2', 'F#1 _ v _ -> none', 'FR#1 unseeded v unseeded -> QF#1/2']);
    expect(playInSeedOf(itemOf(seats, 0), seats, links)).toBeNull();
  });

  it('leaves a reseeded postseason unlinked, counting the byes that wait out the first round among the next round\'s entrants', () => {
    const slots = [slot('WC', SlotKind.ROUND_OF_16, RESEEDED), slot('DIV', SlotKind.QUARTERFINAL, RESEEDED), slot('CONF', SlotKind.SEMIFINAL, RESEEDED), slot('SB', SlotKind.FINAL, RESEEDED)];
    const seats = [
      ...pairs('WC', 'AFC', [[2, 7], [3, 6], [4, 5]]), ...pairs('WC', 'NFC', [[2, 7], [3, 6], [4, 5]], 4),
      seat('DIV', 'AFC', 1, null, null), seat('DIV', 'NFC', 1, null, null),
    ];

    const { matches, problems } = bracketFromSeats(slots, seats);

    expect(problems).toEqual([]);
    expect(matches.map((match) => `${match.slotId}#${String(match.matchNumber)}`)).toEqual([
      'WC#1', 'WC#2', 'WC#3', 'WC#4', 'WC#5', 'WC#6', 'DIV#1', 'DIV#2', 'DIV#3', 'DIV#4', 'CONF#1', 'CONF#2', 'SB#1',
    ]);
    expect(matches.filter((match) => match.advancesTo !== null)).toEqual([]);
  });

  it('leaves the play-in and the third-place game out of the chain, so the semifinals feed the final and their losers the third-place match, semifinal n\'s to side n', () => {
    const slots = [slot('PI', SlotKind.PLAY_IN), slot('SF', SlotKind.SEMIFINAL), slot('3P', SlotKind.THIRD_PLACE), slot('F', SlotKind.FINAL)];
    const { matches, problems } = bracketFromSeats(slots, pairs('SF', 'ALL', [[1, 4], [2, 3]]));

    expect(problems).toEqual([]);
    expect(described(matches)).toEqual([
      'SF#1 ALL:1 v ALL:4 -> F#1/1, loser -> 3P#1/1', 'SF#2 ALL:2 v ALL:3 -> F#1/2, loser -> 3P#1/2', 'F#1 _ v _ -> none', '3P#1 _ v _ -> none',
    ]);
    expect(matches.find((match) => match.slotId === '3P')?.seedGroupIds).toEqual(['ALL']);
  });

  it('sends no semifinal loser anywhere in a competition with no third-place slot', () => {
    const slots = [slot('SF', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)];
    const { matches, problems } = bracketFromSeats(slots, pairs('SF', 'ALL', [[1, 4], [2, 3]]));

    expect(problems).toEqual([]);
    expect(matches.every((match) => match.loserAdvancesTo === null)).toBe(true);
  });

  it('links nothing and reports a third-place shape problem when the third-place slot follows other than two semifinal matches', () => {
    const slots = [slot('QF', SlotKind.QUARTERFINAL), slot('3P', SlotKind.THIRD_PLACE), slot('F', SlotKind.FINAL)];
    const { problems } = bracketFromSeats(slots, pairs('QF', 'ALL', [[1, 4], [2, 3]]));

    expect(problems).toEqual([{ kind: 'THIRD_PLACE_SHAPE', slotId: '3P', matchNumber: null }]);
  });

  it('links nothing and reports a third-place shape problem when the competition has two third-place slots', () => {
    const slots = [slot('SF', SlotKind.SEMIFINAL), slot('3P', SlotKind.THIRD_PLACE), slot('3Q', SlotKind.THIRD_PLACE), slot('F', SlotKind.FINAL)];
    const { matches, problems } = bracketFromSeats(slots, pairs('SF', 'ALL', [[1, 4], [2, 3]]));

    expect(problems).toEqual([{ kind: 'THIRD_PLACE_SHAPE', slotId: '3P', matchNumber: null }]);
    expect(matches.every((match) => match.loserAdvancesTo === null)).toBe(true);
  });

  it('reads the CFP\'s twelve-team bracket: four first-round games feeding the top four seeds\' quarterfinals', () => {
    const slots = [slot('R1', SlotKind.ROUND_OF_16), slot('QF', SlotKind.QUARTERFINAL), slot('SF', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)];
    const seats = [...pairs('R1', 'N', [[8, 9], [5, 12], [6, 11], [7, 10]]), seat('QF', 'N', 1, 1, 1), seat('QF', 'N', 4, 2, 1), seat('QF', 'N', 3, 3, 1), seat('QF', 'N', 2, 4, 1)];

    const { matches, problems } = bracketFromSeats(slots, seats);

    expect(problems).toEqual([]);
    expect(described(matches).filter((line) => line.startsWith('QF'))).toEqual(['QF#1 N:1 v _ -> SF#1/1', 'QF#2 N:4 v _ -> SF#1/2', 'QF#3 N:3 v _ -> SF#2/1', 'QF#4 N:2 v _ -> SF#2/2']);
  });

  describe('a shape the rule cannot read is a problem, and the read stops at that slot', () => {
    const roundOne = slot('R1', SlotKind.QUARTERFINAL);
    const roundTwo = slot('R2', SlotKind.SEMIFINAL);
    const final = slot('F', SlotKind.FINAL);

    it('names a slot whose match count is neither half nor the same as a fixed previous slot\'s', () => {
      const { matches, problems } = bracketFromSeats([roundOne, roundTwo, final], [...pairs('R1', 'G', EIGHT), seat('R2', 'G', 9, 1, 1), seat('R2', 'G', 10, 2, 1)]);
      expect(problems).toEqual([{ kind: 'NEITHER_RATIO', slotId: 'R2', matchNumber: null }]);
      expect(matches.map((match) => match.slotId)).toEqual(['R1', 'R1', 'R1', 'R1']);
    });

    it('names a slot with an odd number of entrants', () => {
      const { problems } = bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1)]);
      expect(problems).toEqual([{ kind: 'NEITHER_RATIO', slotId: 'R1', matchNumber: null }]);
    });

    it('names a same-size match with both sides seeded, which leaves its feeder nowhere to go', () => {
      const seats = [...pairs('R1', 'G', [[3, 6], [4, 5]]), seat('R2', 'G', 1, 1, 1), seat('R2', 'G', 2, 1, 2)];
      const { problems } = bracketFromSeats([roundOne, roundTwo], seats);
      expect(problems).toEqual([{ kind: 'SAME_COUNT_NOT_ONE_UNSEEDED', slotId: 'R2', matchNumber: 1 }]);
    });

    it('names a seat on a match number the slot does not have, and two seats on one side', () => {
      expect(bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1), seat('R1', 'G', 2, 3, 1)]).problems).toEqual([{ kind: 'MATCH_NUMBER_INVALID', slotId: 'R1', matchNumber: 3 }]);
      expect(bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1), seat('R1', 'G', 2, 1, 1)]).problems).toEqual([{ kind: 'MATCH_NUMBER_INVALID', slotId: 'R1', matchNumber: 1 }]);
    });

    it('names a seat with no match after a fixed slot, which nothing would place', () => {
      const { problems } = bracketFromSeats([roundOne, roundTwo], [...pairs('R1', 'G', [[3, 6], [4, 5]]), seat('R2', 'G', 1, null, null), seat('R2', 'G', 2, 2, 1)]);
      expect(problems).toEqual([{ kind: 'SEAT_WITHOUT_MATCH', slotId: 'R2', matchNumber: null }]);
    });

    it('names a main-round seat with a group but no seed: a seat is seeded in its group, or unseeded with neither (#3695)', () => {
      const groupOnly = { ...seat('R1', 'G', 2, 1, 2), seed: null };
      expect(bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1), groupOnly]).problems).toEqual([{ kind: 'SEAT_WITHOUT_SEED_LINE', slotId: 'R1', matchNumber: 1 }]);
    });

    it('refuses an unseeded seat in a round whose winners are reseeded, which pairs them by seed (#3695)', () => {
      const slots = [slot('R1', SlotKind.QUARTERFINAL, RESEEDED), slot('R2', SlotKind.SEMIFINAL, RESEEDED), slot('F', SlotKind.FINAL)];
      const { problems } = bracketFromSeats(slots, [seat('R1', 'G', 1, 1, 1), unseeded('R1', 1, 2), ...pairs('R1', 'G', [[2, 7], [3, 6], [4, 5]], 2)]);
      expect(problems).toEqual([{ kind: 'UNSEEDED_SEAT_IN_RESEEDED_ROUND', slotId: 'R1', matchNumber: 1 }]);
    });

    it('refuses an unseeded seat in a round a reseeded round leads into, whose pairings are made by seed (#3695)', () => {
      const slots = [slot('R1', SlotKind.QUARTERFINAL, RESEEDED), slot('R2', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)];
      const { problems } = bracketFromSeats(slots, [...pairs('R1', 'G', [[3, 6], [4, 5]]), unseeded('R2', 1, 1), seat('R2', 'G', 1, 2, 1)]);
      expect(problems).toEqual([{ kind: 'UNSEEDED_SEAT_IN_RESEEDED_ROUND', slotId: 'R2', matchNumber: 1 }]);
    });

    it('names an unseeded seat that starts on no match: nothing would place it (#3695)', () => {
      const slots = [roundOne, slot('R2', SlotKind.SEMIFINAL)];
      const { problems } = bracketFromSeats(slots, [...pairs('R1', 'G', [[1, 4], [2, 3]]), unseeded('R2', null, null), seat('R2', 'G', 5, 1, 1)]);
      expect(problems).toEqual([{ kind: 'SEAT_WITHOUT_MATCH', slotId: 'R2', matchNumber: null }]);
    });

    it('names a first-round side no seat holds', () => {
      const { problems } = bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1), seat('R1', 'G', 2, null, null)]);
      expect(problems).toEqual([{ kind: 'SIDE_NEITHER_SEEDED_NOR_FED', slotId: 'R1', matchNumber: 1 }]);
    });
  });
});

/** A play-in seat with no seed line (the NCAA's First Four): a match place only. */
function lineless(slotId: string, matchNumber: number, sideNumber: number, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${String(matchNumber)}-${String(sideNumber)}`, slotId, seedGroupId: null, seed: null, matchNumber, startingSideNumber: sideNumber, participantId, teamSetAt: null };
}

const toSeat = (slotId: string, matchNumber: number, outcome: PlayInOutcome, seatId: string): PlayInLink => ({ slotId, matchNumber, outcome, target: { kind: PlayInLinkTargetKind.SEAT, seatId } });
const toSide = (slotId: string, matchNumber: number, outcome: PlayInOutcome, to: number, sideNumber: number): PlayInLink => ({ slotId, matchNumber, outcome, target: { kind: PlayInLinkTargetKind.SIDE, matchNumber: to, sideNumber } });
const { WINNER, LOSER } = PlayInOutcome;

describe('bracketFromSeats with play-in links (10h.2f.2)', () => {
  const slots = [slot('PI', SlotKind.PLAY_IN), slot('SF', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)];
  const main = pairs('SF', 'ALL', [[1, 4], [2, 3]]);
  /** Two First Four games, each with no seed line, whose winners fill the 4 and 3 seats. */
  const firstFour = [lineless('PI', 1, 1), lineless('PI', 1, 2), lineless('PI', 2, 1), lineless('PI', 2, 2)];
  const firstFourLinks = [toSeat('PI', 1, WINNER, 'SF-ALL-4'), toSeat('PI', 2, WINNER, 'SF-ALL-3')];

  it('builds each play-in match from its seats and sends its winner to the side its linked main-round seat starts on', () => {
    const { matches, problems } = bracketFromSeats(slots, [...firstFour, ...main], firstFourLinks);

    expect(problems).toEqual([]);
    expect(described(matches)).toEqual([
      'SF#1 ALL:1 v ALL:4 -> F#1/1', 'SF#2 ALL:2 v ALL:3 -> F#1/2', 'F#1 _ v _ -> none',
      'PI#1 unseeded v unseeded -> SF#1/2', 'PI#2 unseeded v unseeded -> SF#2/2',
    ]);
    // A seat with no seed line names no group, so the play-in match is in none.
    expect(matches.filter((match) => match.slotId === 'PI').map((match) => match.seedGroupIds)).toEqual([[], []]);
  });

  it('leaves a play-in match unlinked while no link names it, and adds nothing for a play-in slot with no seats and no links', () => {
    expect(described(bracketFromSeats(slots, [...firstFour, ...main], firstFourLinks.slice(0, 1)).matches).slice(-1)).toEqual(['PI#2 unseeded v unseeded -> none']);
    expect(bracketFromSeats(slots, main, []).matches.some((match) => match.slotId === 'PI')).toBe(false);
  });

  it('makes a play-in match no seat starts in from the links that fill its sides, a loser and a winner, on a graph shaped like no league\'s', () => {
    const seats = [lineless('PI', 1, 1), lineless('PI', 1, 2), lineless('PI', 2, 1), lineless('PI', 2, 2), ...main];
    const links = [toSeat('PI', 1, WINNER, 'SF-ALL-4'), toSide('PI', 1, LOSER, 3, 2), toSide('PI', 2, WINNER, 3, 1), toSeat('PI', 3, WINNER, 'SF-ALL-3')];
    const { matches, problems } = bracketFromSeats(slots, seats, links);

    expect(problems).toEqual([]);
    expect(described(matches).slice(3)).toEqual([
      'PI#1 unseeded v unseeded -> SF#1/2, loser -> PI#3/2', 'PI#2 unseeded v unseeded -> PI#3/1', 'PI#3 _ v _ -> SF#2/2',
    ]);
  });

  it('reports a play-in side that no seat holds and no link fills, and a link it cannot place: a loser to a seat, or a seat with no main-round match', () => {
    expect(bracketFromSeats(slots, [lineless('PI', 1, 1), ...main], []).problems).toEqual([{ kind: 'SIDE_NEITHER_SEEDED_NOR_FED', slotId: 'PI', matchNumber: 1 }]);
    expect(bracketFromSeats(slots, [...firstFour, ...main], [toSeat('PI', 1, LOSER, 'SF-ALL-4')]).problems).toEqual([{ kind: 'PLAY_IN_LINK_INVALID', slotId: 'PI', matchNumber: 1 }]);
    expect(bracketFromSeats(slots, [...firstFour, ...main], [toSeat('PI', 1, WINNER, 'PI-2-1')]).problems).toEqual([{ kind: 'PLAY_IN_LINK_INVALID', slotId: 'PI', matchNumber: 1 }]);
    expect(bracketFromSeats(slots, [...firstFour, ...main], [toSide('PI', 1, WINNER, 2, 1)]).problems).toEqual([{ kind: 'PLAY_IN_LINK_INVALID', slotId: 'PI', matchNumber: 1 }]);
  });
});

describe('a play-in team\'s seed (10h.2f.2)', () => {
  const main = pairs('SF', 'ALL', [[1, 4], [2, 3]]);
  const seats = [lineless('PI', 1, 1), lineless('PI', 1, 2), lineless('PI', 2, 1), lineless('PI', 2, 2), ...main];

  it('is the seed of the main-round seat its match\'s winner is linked to, followed through the slot\'s other matches, and none while no link reaches a seat', () => {
    const links = [toSide('PI', 1, WINNER, 3, 1), toSeat('PI', 3, WINNER, 'SF-ALL-4')];
    expect(playInSeedOf(seats[0], seats, links)).toBe(4);
    expect(playInSeedOf(seats[2], seats, links)).toBeNull();
  });

  it('is a seeded play-in seat\'s own seed, whatever its link says', () => {
    const seeded = { ...seat('PI', 'ALL', 7, 1, 1) };
    expect(playInSeedOf(seeded, [seeded, ...main], [toSeat('PI', 1, WINNER, 'SF-ALL-4')])).toBe(7);
  });
});

describe('seats holding release (10h.2f.2)', () => {
  const main = pairs('SF', 'ALL', [[1, 4], [2, 3]]).map((each) => ({ ...each, participantId: each.seed === 4 || each.seed === 3 ? null : `team-${String(each.seed)}` }));

  it('counts a main-round seat a play-in fills until both of its play-in teams are seated, then lets it wait for the play-in', () => {
    const links = [toSeat('PI', 1, WINNER, 'SF-ALL-4'), toSeat('PI', 2, WINNER, 'SF-ALL-3')];
    const halfSeated = [lineless('PI', 1, 1, 'a'), lineless('PI', 1, 2, 'b'), lineless('PI', 2, 1, 'c'), lineless('PI', 2, 2), ...main];
    expect(seatsHoldingRelease(halfSeated, links)).toBe(2);
    const seated = halfSeated.map((each) => (each.seatId === 'PI-2-2' ? { ...each, participantId: 'd' } : each));
    expect(seatsHoldingRelease(seated, links)).toBe(0);
  });

  it('counts an empty seat no link fills, and a fed seat whose play-in match waits on another match with an empty seat', () => {
    expect(seatsHoldingRelease(main, [])).toBe(2);
    const links = [toSide('PI', 1, WINNER, 2, 2), toSeat('PI', 2, WINNER, 'SF-ALL-4'), toSeat('PI', 3, WINNER, 'SF-ALL-3')];
    const seats = [lineless('PI', 1, 1, 'a'), lineless('PI', 1, 2), lineless('PI', 2, 1, 'c'), lineless('PI', 3, 1, 'e'), lineless('PI', 3, 2, 'f'), ...main];
    // PI#2's side 2 waits on PI#1, which has an empty seat: the 4 seat and that empty seat hold release.
    expect(seatsHoldingRelease(seats, links)).toBe(2);
  });

  it('counts a seat with a seed but no group yet, whose group the Season sets with its team (a World Cup third, 10h.3a), even once a team holds it, and not once both are set', () => {
    const third = { ...seat('R32', 'ALL', 3, 1, 2), seatId: 'third', seedGroupId: null };
    const filled = main.map((each) => ({ ...each, participantId: each.participantId ?? 'x' }));
    expect(seatsHoldingRelease([...filled, third], [])).toBe(1);
    // A team with no group (a direct write past the route's both-or-neither rule) still holds release.
    expect(seatsHoldingRelease([...filled, { ...third, participantId: 'usa' }], [])).toBe(1);
    expect(seatsHoldingRelease([...filled, { ...third, participantId: 'usa', seedGroupId: 'A' }], [])).toBe(0);
  });
});

describe('the play-in seats behind a fed seat, and which a link correction re-points (10h.2f.2)', () => {
  // A shape neither league has: PI#1's winner meets PI#2's seated team in PI#2, whose winner takes
  // the 4 seat; PI#3's winner takes the 3 seat.
  const main = pairs('SF', 'ALL', [[1, 4], [2, 3]]);
  const seats = [lineless('PI', 1, 1, 'a'), lineless('PI', 1, 2, 'b'), lineless('PI', 2, 1, 'c'), lineless('PI', 3, 1, 'e'), lineless('PI', 3, 2, 'f'), ...main];
  const links = [toSide('PI', 1, WINNER, 2, 2), toSeat('PI', 2, WINNER, 'SF-ALL-4'), toSeat('PI', 3, WINNER, 'SF-ALL-3')];

  it('walks a fed seat\'s play-in through side links to every seat that may come through it, and nothing for a seat no play-in feeds', () => {
    expect(playInSeatsFeeding('SF-ALL-4', seats, links)?.seats.map((each) => each.seatId).sort()).toEqual(['PI-1-1', 'PI-1-2', 'PI-2-1']);
    expect(playInSeatsFeeding('SF-ALL-4', seats, links)?.complete).toBe(true);
    expect(playInSeatsFeeding('SF-ALL-1', seats, links)).toBeNull();
  });

  it('re-points only the seats whose play-in teams change: a swap re-points both, an unchanged correction none', () => {
    expect(seatsRefedBy(seats, links, links)).toEqual([]);
    const swapped = [toSide('PI', 1, WINNER, 2, 2), toSeat('PI', 2, WINNER, 'SF-ALL-3'), toSeat('PI', 3, WINNER, 'SF-ALL-4')];
    expect(seatsRefedBy(seats, links, swapped).sort()).toEqual(['SF-ALL-3', 'SF-ALL-4']);
    // Dropping the side link leaves the 4 seat fed by PI#2 alone: re-pointed. The 3 seat keeps its play-in.
    const withoutSide = [toSeat('PI', 2, WINNER, 'SF-ALL-4'), toSeat('PI', 3, WINNER, 'SF-ALL-3')];
    expect(seatsRefedBy(seats, links, withoutSide)).toEqual(['SF-ALL-4']);
  });
});

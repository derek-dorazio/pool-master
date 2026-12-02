/**
 * A postseason's bracket from its seats (#2182): the generic advancement rule over the ordered
 * knockout slots, with each bracket shape a league publishes, and a problem for every shape the
 * rule cannot read.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, thirdPlaceLinksOf, SlotKind, SlotPairing, type BracketSeat, type BracketSlot, type SeatedBracketMatch } from '@poolmaster/shared/domain';

const FIXED = SlotPairing.FIXED;
const RESEEDED = SlotPairing.RESEEDED;

function slot(slotId: string, slotKind: SlotKind, pairing: SlotPairing = FIXED): BracketSlot {
  return { slotId, slotKind, pairing };
}

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number | null, startingSideNumber: number | null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId: null };
}

/** A first round of `group` seeded by pairs, match n holding `pairs[n - 1]` (better seed on side 1), from match `first`. */
function pairs(slotId: string, group: string, seeds: ReadonlyArray<readonly [number, number]>, first = 1): BracketSeat[] {
  return seeds.flatMap(([top, bottom], index) => [seat(slotId, group, top, first + index, 1), seat(slotId, group, bottom, first + index, 2)]);
}

/** Each match as `slot#n -> slot#n/side` (or `-> final`/`-> unlinked`), with its seeds `group:seed` by side or `_` for a fed side. */
function described(matches: readonly SeatedBracketMatch[]): string[] {
  return matches.map((match) => {
    const sides = match.sides.map((side) => (side.seat === null ? '_' : `${side.seat.seedGroupId}:${String(side.seat.seed)}`)).join(' v ');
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

    it('names a first-round side no seat holds', () => {
      const { problems } = bracketFromSeats([roundOne], [seat('R1', 'G', 1, 1, 1), seat('R1', 'G', 2, null, null)]);
      expect(problems).toEqual([{ kind: 'SIDE_NEITHER_SEEDED_NOR_FED', slotId: 'R1', matchNumber: 1 }]);
    });
  });
});

describe('thirdPlaceLinksOf', () => {
  const slots = [slot('SF', SlotKind.SEMIFINAL), slot('3P', SlotKind.THIRD_PLACE), slot('F', SlotKind.FINAL)];
  const semis = [{ slotId: 'SF', matchNumber: 2 }, { slotId: 'SF', matchNumber: 1 }];

  it('links semifinal n\'s loser to side n of the one third-place match, whatever order the matches come in', () => {
    expect(thirdPlaceLinksOf(slots, [...semis, { slotId: '3P', matchNumber: 7 }])).toEqual({
      links: [
        { from: { slotId: 'SF', matchNumber: 1 }, to: { slotId: '3P', matchNumber: 7, sideNumber: 1 } },
        { from: { slotId: 'SF', matchNumber: 2 }, to: { slotId: '3P', matchNumber: 7, sideNumber: 2 } },
      ],
    });
  });

  it('is null for a competition with no third-place slot, so a bracket without one is untouched', () => {
    expect(thirdPlaceLinksOf([slot('SF', SlotKind.SEMIFINAL), slot('F', SlotKind.FINAL)], semis)).toBeNull();
  });

  it('links nothing and reports the shape when there are three semifinal matches', () => {
    expect(thirdPlaceLinksOf(slots, [...semis, { slotId: 'SF', matchNumber: 3 }, { slotId: '3P', matchNumber: 1 }]))
      .toEqual({ problem: { kind: 'THIRD_PLACE_SHAPE', slotId: '3P', matchNumber: null } });
  });

  it('links nothing and reports the shape when there are two third-place matches', () => {
    expect(thirdPlaceLinksOf(slots, [...semis, { slotId: '3P', matchNumber: 1 }, { slotId: '3P', matchNumber: 2 }]))
      .toEqual({ problem: { kind: 'THIRD_PLACE_SHAPE', slotId: '3P', matchNumber: null } });
  });

  it('links nothing and reports the shape when the semifinals are not numbered 1 and 2', () => {
    expect(thirdPlaceLinksOf(slots, [{ slotId: 'SF', matchNumber: 2 }, { slotId: 'SF', matchNumber: 3 }, { slotId: '3P', matchNumber: 1 }]))
      .toEqual({ problem: { kind: 'THIRD_PLACE_SHAPE', slotId: '3P', matchNumber: null } });
  });
});

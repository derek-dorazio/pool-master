import { expect } from '@jest/globals';
import {
  bracketFromSeats,
  BracketShapeProblemKind,
  MatchSide,
  MatchStatus,
  SlotKind,
  SlotPairing,
  type BracketSeat,
  type BracketSlot,
  type MatchSeedGroup,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import type { EventBracketSeats } from '@poolmaster/shared/db';
import {
  findReseededPlaceGaps,
  findRoundMatchupProblems,
  proposeRoundMatchups,
  type ReseedBye,
  type RoundMatchup,
} from '../../../packages/core-api/src/modules/events/bracket-reseed';
import { reseedByesOf } from '../../../packages/core-api/src/modules/events/seeded-bracket';
import {
  findBracketProblem,
  PickHolderKind,
  predictedOn,
  resolveBracketPicks,
  type BracketPick,
  type PickHolder,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/bracket-picks';
import { legacyMatch, withHomeAway } from '../../support/match-sides';
import { bracketRoundSlots } from '../../support/round-slots';

// #2749: a reseeded bracket whose byes wait out the first round on match-less seats, read as the
// seats and the match seed group rows make it (never hand-set groups). The NFL's shape first, then
// an invented league, so the rule is not the NFL's.

/** A team's id is its group and seed: "AFC-1" is the AFC's 1 seed. Field rows use the same ids. */
const seedOf = new Map(['AFC', 'NFC', 'X', 'Y'].flatMap((group) => [1, 2, 3, 4, 5, 6, 7].map((seed) => [`${group}-${seed}`, seed] as const)));

const SLOT_KINDS = [SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL] as const;

/** Four knockout slots, every one paired by reseeding, as the NFL's reference data has them. */
function reseededSlots(count = 4): BracketSlot[] {
  return SLOT_KINDS.slice(SLOT_KINDS.length - count).map((slotKind) => ({ slotId: `slot-${slotKind}`, slotKind, pairing: SlotPairing.RESEEDED }));
}

function seat(slotId: string, group: string, seed: number, matchNumber: number | null, startingSideNumber: number | null): BracketSeat {
  return { seatId: `${slotId}-${group}-${seed}`, slotId, seedGroupId: group, seed, matchNumber, startingSideNumber, participantId: `${group}-${seed}`, teamSetAt: null };
}

/** A group's first-round pairs as seeds, better seed on side 1, from match `first`. */
function firstRound(slotId: string, group: string, pairs: readonly (readonly [number, number])[], first: number): BracketSeat[] {
  return pairs.flatMap(([better, worse], index) => [seat(slotId, group, better, first + index, 1), seat(slotId, group, worse, first + index, 2)]);
}

const [WILD_CARD, DIVISIONAL, CONFERENCE, SUPER_BOWL] = reseededSlots().map((slot) => slot.slotId);

/** The NFL's seats: 2-7 play Wild Card weekend, AFC matches 1-3 and NFC 4-6; each 1 seed waits out the round. */
const NFL_SEATS: BracketSeat[] = [
  ...firstRound(WILD_CARD, 'AFC', [[2, 7], [3, 6], [4, 5]], 1),
  ...firstRound(WILD_CARD, 'NFC', [[2, 7], [3, 6], [4, 5]], 4),
  seat(DIVISIONAL, 'AFC', 1, null, null),
  seat(DIVISIONAL, 'NFC', 1, null, null),
];

/** The NFL's match seed group rows: Divisional 1-2 AFC and 3-4 NFC, Conference 1 AFC and 2 NFC, none for the Super Bowl. */
const NFL_MATCH_GROUPS: MatchSeedGroup[] = [
  { slotId: DIVISIONAL, matchNumber: 1, seedGroupId: 'AFC' },
  { slotId: DIVISIONAL, matchNumber: 2, seedGroupId: 'AFC' },
  { slotId: DIVISIONAL, matchNumber: 3, seedGroupId: 'NFC' },
  { slotId: DIVISIONAL, matchNumber: 4, seedGroupId: 'NFC' },
  { slotId: CONFERENCE, matchNumber: 1, seedGroupId: 'AFC' },
  { slotId: CONFERENCE, matchNumber: 2, seedGroupId: 'NFC' },
];

/**
 * The event's bracket as the seated load stores it: one row per match, each side its seat's team
 * (side 1 away, side 2 home, as the stored sides are), and its seed group where exactly one reaches it.
 */
function storedBracket(slots: readonly BracketSlot[], seats: readonly BracketSeat[], matchGroups: readonly MatchSeedGroup[]): SportEventRoundMatch[] {
  const { matches, problems } = bracketFromSeats(slots, seats, [], matchGroups);
  expect(problems).toEqual([]);
  const roundSlots = bracketRoundSlots(slots.length, { pairing: SlotPairing.RESEEDED });
  const roundOf = new Map(slots.map((slot, index) => [slot.slotId, index + 1]));
  return matches.map((match) => {
    const roundNumber = roundOf.get(match.slotId) ?? 0;
    const group = match.seedGroupIds.length === 1 ? match.seedGroupIds[0] : null;
    return legacyMatch({
      id: `r${roundNumber}m${match.matchNumber}`,
      sportEventId: 'playoffs',
      roundNumber,
      slot: roundSlots[roundNumber - 1],
      matchNumber: match.matchNumber,
      awaySportEventParticipantId: match.sides[0].seat?.participantId ?? null,
      homeSportEventParticipantId: match.sides[1].seat?.participantId ?? null,
      seedGroupId: group,
      seedGroupCode: group,
      seedGroupName: group,
    });
  });
}

/** The byes the event reads from its seats, each team's field row its own id. */
function byesOf(slots: readonly BracketSlot[], seats: readonly BracketSeat[]): ReseedBye[] {
  const data: Pick<EventBracketSeats, 'rounds' | 'seats'> = {
    rounds: slots.map((slot, index) => ({ roundNumber: index + 1, seasonSlotId: slot.slotId, slotKind: slot.slotKind, pairing: slot.pairing })),
    seats: [...seats],
  };
  return reseedByesOf(data, seats.flatMap((each) => (each.participantId === null ? [] : [{ id: each.participantId, participantId: each.participantId }])));
}

/** The bracket with each named match of a round won by the team given. */
function won(bracket: readonly SportEventRoundMatch[], roundNumber: number, winners: ReadonlyMap<number, string>): SportEventRoundMatch[] {
  return bracket.map((match) => {
    const winner = match.roundNumber === roundNumber ? winners.get(match.matchNumber) : undefined;
    if (winner === undefined) return match;
    const home = match.sides.find((side) => side.sideNumber === 2)?.sportEventParticipantId;
    return withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide: home === winner ? MatchSide.HOME : MatchSide.AWAY });
  });
}

/** The bracket with a round's matchups placed, as setting the round stores them. */
function placed(bracket: readonly SportEventRoundMatch[], roundNumber: number, matchups: readonly RoundMatchup[]): SportEventRoundMatch[] {
  return bracket.map((match) => {
    const matchup = match.roundNumber === roundNumber ? matchups.find((each) => each.matchNumber === match.matchNumber) : undefined;
    if (matchup === undefined) return match;
    const team = (sideNumber: number) => matchup.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;
    return withHomeAway(match, { awaySportEventParticipantId: team(1), homeSportEventParticipantId: team(2) });
  });
}

/** A matchup with its host on side 2 and the visitor on side 1. */
const pair = (matchNumber: number, host: string, visitor: string): RoundMatchup => ({ matchNumber, sides: [{ sideNumber: 1, sportEventParticipantId: visitor }, { sideNumber: 2, sportEventParticipantId: host }] });

// AFC: the 7 upsets the 2, the 3 and the 5 win; NFC: the better seed wins every game.
const WILD_CARD_WINNERS = new Map([[1, 'AFC-7'], [2, 'AFC-3'], [3, 'AFC-5'], [4, 'NFC-2'], [5, 'NFC-3'], [6, 'NFC-4']]);

describe('a seated NFL bracket\'s match groups (#2749)', () => {
  it('gives each Divisional and Conference Championship match its conference from the match seed group rows, and the Super Bowl none', () => {
    const { matches, problems } = bracketFromSeats(reseededSlots(), NFL_SEATS, [], NFL_MATCH_GROUPS);

    expect(problems).toEqual([]);
    const groupsOf = (slotId: string) => matches.filter((match) => match.slotId === slotId).map((match) => match.seedGroupIds);
    expect(groupsOf(WILD_CARD)).toEqual([['AFC'], ['AFC'], ['AFC'], ['NFC'], ['NFC'], ['NFC']]);
    expect(groupsOf(DIVISIONAL)).toEqual([['AFC'], ['AFC'], ['NFC'], ['NFC']]);
    expect(groupsOf(CONFERENCE)).toEqual([['AFC'], ['NFC']]);
    expect(groupsOf(SUPER_BOWL)).toEqual([[]]);
  });

  it('leaves every match after Wild Card weekend with no group without the rows, which is why the event could not release', () => {
    const { matches } = bracketFromSeats(reseededSlots(), NFL_SEATS);

    expect(matches.filter((match) => match.slotId !== WILD_CARD).every((match) => match.seedGroupIds.length === 0)).toBe(true);
  });

  it('refuses a row naming another group than the match\'s seats give it', () => {
    const conflicting = [{ slotId: WILD_CARD, matchNumber: 1, seedGroupId: 'NFC' }];

    expect(bracketFromSeats(reseededSlots(), NFL_SEATS, [], conflicting).problems).toEqual([{ kind: BracketShapeProblemKind.MATCH_GROUP_CONFLICT, slotId: WILD_CARD, matchNumber: 1 }]);
  });

  it('refuses a row naming another group than a fixed link gives the match', () => {
    const slots = reseededSlots(2).map((slot) => ({ ...slot, pairing: SlotPairing.FIXED }));
    const seats = [...firstRound(slots[0].slotId, 'X', [[1, 4], [2, 3]], 1)];
    const conflicting = [{ slotId: slots[1].slotId, matchNumber: 1, seedGroupId: 'Y' }];

    expect(bracketFromSeats(slots, seats, [], conflicting).problems).toEqual([{ kind: BracketShapeProblemKind.MATCH_GROUP_CONFLICT, slotId: slots[1].slotId, matchNumber: 1 }]);
  });

  it('refuses a row for a match the slot does not have', () => {
    const past = [...NFL_MATCH_GROUPS, { slotId: DIVISIONAL, matchNumber: 5, seedGroupId: 'NFC' }];

    expect(bracketFromSeats(reseededSlots(), NFL_SEATS, [], past).problems).toEqual([{ kind: BracketShapeProblemKind.MATCH_GROUP_CONFLICT, slotId: DIVISIONAL, matchNumber: 5 }]);
  });
});

describe('a seated NFL bracket\'s byes in its reseeded rounds (#2749)', () => {
  const slots = reseededSlots();
  const bracket = storedBracket(slots, NFL_SEATS, NFL_MATCH_GROUPS);
  const byes = byesOf(slots, NFL_SEATS);

  it('reads each 1 seed as entering the Divisional round on a bye, in its conference', () => {
    expect(byes).toEqual([
      { roundNumber: 2, sportEventParticipantId: 'AFC-1', seedGroupId: 'AFC' },
      { roundNumber: 2, sportEventParticipantId: 'NFC-1', seedGroupId: 'NFC' },
    ]);
  });

  it('finds no open place without a team to come once the byes count, and the 1 seed missing in each conference without them', () => {
    expect(findReseededPlaceGaps(bracket, byes)).toEqual([]);
    expect(findReseededPlaceGaps(bracket).filter((gap) => gap.roundNumber === 2)).toEqual([
      { roundNumber: 2, seedGroupId: 'AFC', seedGroupName: 'AFC', openPlaces: 4, winnersToCome: 3 },
      { roundNumber: 2, seedGroupId: 'NFC', seedGroupName: 'NFC', openPlaces: 4, winnersToCome: 3 },
    ]);
  });

  it('proposes the Divisional round within each conference: the 1 seed hosts the worst seed left, the other two winners meet', () => {
    const { matchups, problems } = proposeRoundMatchups(won(bracket, 1, WILD_CARD_WINNERS), 2, seedOf, byes);

    expect(problems).toEqual([]);
    expect(matchups).toEqual([
      pair(1, 'AFC-1', 'AFC-7'),
      pair(2, 'AFC-3', 'AFC-5'),
      pair(3, 'NFC-1', 'NFC-4'),
      pair(4, 'NFC-2', 'NFC-3'),
    ]);
  });

  it('accepts the proposal as the round\'s matchups, and refuses a 1 seed moved to the other conference\'s match', () => {
    const afterWildCard = won(bracket, 1, WILD_CARD_WINNERS);
    const { matchups } = proposeRoundMatchups(afterWildCard, 2, seedOf, byes);

    expect(findRoundMatchupProblems(afterWildCard, 2, matchups, seedOf, byes)).toEqual([]);
    const crossed = [pair(1, 'NFC-1', 'AFC-7'), pair(2, 'AFC-3', 'AFC-5'), pair(3, 'AFC-1', 'NFC-4'), pair(4, 'NFC-2', 'NFC-3')];
    expect(findRoundMatchupProblems(afterWildCard, 2, crossed, seedOf, byes)).toEqual([
      'match 1 side 2 names a team from NFC, but the match is in AFC',
      'match 3 side 2 names a team from AFC, but the match is in NFC',
    ]);
  });

  it('counts each 1 seed once after the Divisional round is set: the same proposal again, and three Wild Card winners still to come, not four', () => {
    const afterWildCard = won(bracket, 1, WILD_CARD_WINNERS);
    const { matchups } = proposeRoundMatchups(afterWildCard, 2, seedOf, byes);
    const set = placed(afterWildCard, 2, matchups);

    expect(proposeRoundMatchups(set, 2, seedOf, byes)).toEqual({ matchups, problems: [] });
    expect(findRoundMatchupProblems(set, 2, matchups, seedOf, byes)).toEqual([]);
    expect(findReseededPlaceGaps(set, byes).filter((gap) => gap.roundNumber === 2).map((gap) => gap.winnersToCome)).toEqual([3, 3]);
  });

  it('keeps the Conference Championships within each conference, the better seed hosting, and pairs the two champions in the Super Bowl', () => {
    const afterWildCard = won(bracket, 1, WILD_CARD_WINNERS);
    const divisional = placed(afterWildCard, 2, proposeRoundMatchups(afterWildCard, 2, seedOf, byes).matchups);
    const afterDivisional = won(divisional, 2, new Map([[1, 'AFC-1'], [2, 'AFC-3'], [3, 'NFC-4'], [4, 'NFC-2']]));

    const conference = proposeRoundMatchups(afterDivisional, 3, seedOf, byes);
    expect(conference).toEqual({ matchups: [pair(1, 'AFC-1', 'AFC-3'), pair(2, 'NFC-2', 'NFC-4')], problems: [] });

    const afterConference = won(placed(afterDivisional, 3, conference.matchups), 3, new Map([[1, 'AFC-1'], [2, 'NFC-2']]));
    expect(proposeRoundMatchups(afterConference, 4, seedOf, byes)).toEqual({ matchups: [pair(1, 'AFC-1', 'NFC-2')], problems: [] });
  });
});

describe('any reseeded bracket with byes, not only the NFL\'s (#2749)', () => {
  // Two groups of six: seeds 1 and 2 wait out the first round, 3 plays 6 and 4 plays 5. The second
  // round's matches 1-2 are X's and 3-4 Y's, the third round's 1 X's and 2 Y's, the final league-wide.
  const slots = reseededSlots();
  const [first, second, third] = slots.map((slot) => slot.slotId);
  const seats = [
    ...firstRound(first, 'X', [[3, 6], [4, 5]], 1),
    ...firstRound(first, 'Y', [[3, 6], [4, 5]], 3),
    seat(second, 'X', 1, null, null), seat(second, 'X', 2, null, null),
    seat(second, 'Y', 1, null, null), seat(second, 'Y', 2, null, null),
  ];
  const groups: MatchSeedGroup[] = [
    { slotId: second, matchNumber: 1, seedGroupId: 'X' }, { slotId: second, matchNumber: 2, seedGroupId: 'X' },
    { slotId: second, matchNumber: 3, seedGroupId: 'Y' }, { slotId: second, matchNumber: 4, seedGroupId: 'Y' },
    { slotId: third, matchNumber: 1, seedGroupId: 'X' }, { slotId: third, matchNumber: 2, seedGroupId: 'Y' },
  ];
  const bracket = storedBracket(slots, seats, groups);
  const byes = byesOf(slots, seats);

  it('counts two byes in each group, so the release finds no gap', () => {
    expect(byes.map((bye) => bye.sportEventParticipantId)).toEqual(['X-1', 'X-2', 'Y-1', 'Y-2']);
    expect(findReseededPlaceGaps(bracket, byes)).toEqual([]);
  });

  it('pairs each group\'s four teams best with worst, the byes hosting', () => {
    const afterFirst = won(bracket, 1, new Map([[1, 'X-6'], [2, 'X-4'], [3, 'Y-3'], [4, 'Y-4']]));

    expect(proposeRoundMatchups(afterFirst, 2, seedOf, byes)).toEqual({
      matchups: [pair(1, 'X-1', 'X-6'), pair(2, 'X-2', 'X-4'), pair(3, 'Y-1', 'Y-4'), pair(4, 'Y-2', 'Y-3')],
      problems: [],
    });
  });
});

describe('a reseeded bracket with no byes (#2749)', () => {
  it('reads no byes and proposes as before: the rows and the new parameter change nothing', () => {
    const slots = reseededSlots(3);
    const [first, second] = slots.map((slot) => slot.slotId);
    const seats = [...firstRound(first, 'X', [[1, 4], [2, 3]], 1), ...firstRound(first, 'Y', [[1, 4], [2, 3]], 3)];
    const bracket = storedBracket(slots, seats, [{ slotId: second, matchNumber: 1, seedGroupId: 'X' }, { slotId: second, matchNumber: 2, seedGroupId: 'Y' }]);
    const afterFirst = won(bracket, 1, new Map([[1, 'X-1'], [2, 'X-3'], [3, 'Y-4'], [4, 'Y-2']]));

    expect(byesOf(slots, seats)).toEqual([]);
    expect(proposeRoundMatchups(afterFirst, 2, seedOf, [])).toEqual(proposeRoundMatchups(afterFirst, 2, seedOf));
    expect(proposeRoundMatchups(afterFirst, 2, seedOf).matchups).toEqual([pair(1, 'X-1', 'X-3'), pair(2, 'Y-2', 'Y-4')]);
  });
});

describe('an NFL bracket pick\'em with byes waiting out Wild Card weekend (#2749)', () => {
  const slots = reseededSlots();
  const bracket = storedBracket(slots, NFL_SEATS, NFL_MATCH_GROUPS);
  const byes = byesOf(slots, NFL_SEATS);
  const pick = (match: string, team: string): BracketPick => ({ sportEventRoundMatchId: match, sportEventParticipantId: team, fedSeasonSeatId: null });
  const teamOn = (sides: ReadonlyMap<number, PickHolder | null> | undefined, sideNumber: number): string | null => {
    const holder = predictedOn(sides, sideNumber);
    return holder?.kind === PickHolderKind.TEAM ? holder.participantId : null;
  };
  const wildCardPicks = [...WILD_CARD_WINNERS].map(([matchNumber, team]) => pick(`r1m${matchNumber}`, team));

  it('can be filled in as a bracket before Wild Card weekend once the byes count, and could not without them', () => {
    expect(findBracketProblem(bracket, seedOf, byes)).toBeNull();
    expect(findBracketProblem(bracket, seedOf)).not.toBeNull();
  });

  it('puts each 1 seed in the entry\'s Divisional games, hosting the worst seed the entry picked to win in its conference', () => {
    const { sides } = resolveBracketPicks(bracket, wildCardPicks, seedOf, new Set(), [], byes);

    const divisional = [1, 2, 3, 4].map((matchNumber) => [teamOn(sides.get(`r2m${matchNumber}`), 2), teamOn(sides.get(`r2m${matchNumber}`), 1)]);
    expect(divisional).toEqual([['AFC-1', 'AFC-7'], ['AFC-3', 'AFC-5'], ['NFC-1', 'NFC-4'], ['NFC-2', 'NFC-3']]);
  });

  it('keeps a Divisional pick of a 1 seed, and its Conference Championship and Super Bowl picks, all the way to the final', () => {
    const picks = [
      ...wildCardPicks,
      pick('r2m1', 'AFC-1'), pick('r2m2', 'AFC-3'), pick('r2m3', 'NFC-1'), pick('r2m4', 'NFC-2'),
      pick('r3m1', 'AFC-1'), pick('r3m2', 'NFC-1'),
      pick('r4m1', 'AFC-1'),
    ];

    const { kept, stranded } = resolveBracketPicks(bracket, picks, seedOf, new Set(), [], byes);

    expect(stranded).toEqual([]);
    expect(kept).toHaveLength(picks.length);
  });

  it('counts each 1 seed once after the Divisional round is set: the same games as the entry\'s picks put them', () => {
    const decided = won(bracket, 1, WILD_CARD_WINNERS);
    const { matchups } = proposeRoundMatchups(decided, 2, seedOf, byes);
    const set = placed(decided, 2, matchups);

    const before = resolveBracketPicks(bracket, wildCardPicks, seedOf, new Set(), [], byes);
    const after = resolveBracketPicks(set, wildCardPicks, seedOf, new Set(), [], byes);

    for (const matchNumber of [1, 2, 3, 4]) {
      expect([teamOn(after.sides.get(`r2m${matchNumber}`), 1), teamOn(after.sides.get(`r2m${matchNumber}`), 2)])
        .toEqual([teamOn(before.sides.get(`r2m${matchNumber}`), 1), teamOn(before.sides.get(`r2m${matchNumber}`), 2)]);
    }
  });
});

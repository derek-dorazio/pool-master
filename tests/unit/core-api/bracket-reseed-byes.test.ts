import { expect } from '@jest/globals';
import {
  bracketFromSeats,
  MatchStatus,
  SlotKind,
  SlotPairing,
  type BracketSeat,
  type BracketSlot,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import {
  findReseededPlaceGaps,
  findUnevenReseedGroups,
  findRoundMatchupProblems,
  proposeRoundMatchups,
  type ReseedBye,
  type RoundMatchup,
} from '../../../packages/core-api/src/modules/events/bracket-reseed';
import { reseedByesOf } from '../../../packages/core-api/src/modules/events/seeded-bracket';
import {
  findBracketProblem,
  predictedOn,
  resolveBracketPicks,
  type BracketPick,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/bracket-picks';
import { PickHolderKind, type PickHolder } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
import { legacyMatch, MatchSide, withHomeAway } from '../../support/match-sides';
import { bracketRoundSlots } from '../../support/round-slots';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

// #2749: a reseeded bracket whose byes wait out the first round on match-less seats, read as the
// seats and the match seed group rows make it (never hand-set groups). The NFL's shape first, then
// an invented league, so the rule is not the NFL's.

/** A team's id is its group and seed: "AFC-1" is the AFC's 1 seed. Field rows use the same ids. */
const seedOf = new Map(['AFC', 'NFC', 'X', 'Y'].flatMap((group) => [1, 2, 3, 4, 5, 6, 7].map((seed) => [`${group}-${seed}`, seed] as const)));

const SLOT_KINDS = [SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL] as const;

/** Four knockout slots, every one paired by reseeding, as the NFL's reference data has them. */
function reseededSlots(count = 4): BracketSlot[] {
  return SLOT_KINDS.slice(SLOT_KINDS.length - count).map((slotKind) => ({ slotId: `slot-${slotKind}`, kindDefinition: kindDefinitionOf(slotKind), pairing: SlotPairing.RESEEDED }));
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

/**
 * The event's bracket as the seated load stores it: one row per match, each side its seat's team
 * (side 1 away, side 2 home, as the stored sides are), and its seed group where exactly one reaches it.
 */
function storedBracket(slots: readonly BracketSlot[], seats: readonly BracketSeat[]): SportEventRoundMatchResults[] {
  const { matches, problems } = bracketFromSeats(slots, seats);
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
    rounds: slots.map((slot, index) => ({ roundNumber: index + 1, seasonSlotId: slot.slotId, kindDefinition: slot.kindDefinition, pairing: slot.pairing })),
    seats: [...seats],
  };
  return reseedByesOf(data, seats.flatMap((each) => (each.participantId === null ? [] : [{ id: each.participantId, participantId: each.participantId }])));
}

/** The bracket with each named match of a round won by the team given. */
function won(bracket: readonly SportEventRoundMatchResults[], roundNumber: number, winners: ReadonlyMap<number, string>): SportEventRoundMatchResults[] {
  return bracket.map((match) => {
    const winner = match.roundNumber === roundNumber ? winners.get(match.matchNumber) : undefined;
    if (winner === undefined) return match;
    const home = match.sides.find((side) => side.sideNumber === 2)?.sportEventParticipantId;
    return withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide: home === winner ? MatchSide.HOME : MatchSide.AWAY });
  });
}

/** The bracket with a round's matchups placed, as setting the round stores them. */
function placed(bracket: readonly SportEventRoundMatchResults[], roundNumber: number, matchups: readonly RoundMatchup[]): SportEventRoundMatchResults[] {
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

describe('a seated NFL bracket\'s seed groups (#2749)', () => {
  it('gives each Wild Card match its seats\' conference and every later match none: a reseeded match takes its teams\' group', () => {
    const { matches, problems } = bracketFromSeats(reseededSlots(), NFL_SEATS);

    expect(problems).toEqual([]);
    const groupsOf = (slotId: string) => matches.filter((match) => match.slotId === slotId).map((match) => match.seedGroupIds);
    expect(groupsOf(WILD_CARD)).toEqual([['AFC'], ['AFC'], ['AFC'], ['NFC'], ['NFC'], ['NFC']]);
    expect([DIVISIONAL, CONFERENCE, SUPER_BOWL].flatMap(groupsOf).every((groups) => groups.length === 0)).toBe(true);
  });
});

describe('a seated NFL bracket\'s byes in its reseeded rounds (#2749)', () => {
  const slots = reseededSlots();
  const bracket = storedBracket(slots, NFL_SEATS);
  const byes = byesOf(slots, NFL_SEATS);

  it('reads each 1 seed as entering the Divisional round on a bye, in its conference', () => {
    expect(byes).toEqual([
      { roundNumber: 2, sportEventParticipantId: 'AFC-1', seedGroupId: 'AFC' },
      { roundNumber: 2, sportEventParticipantId: 'NFC-1', seedGroupId: 'NFC' },
    ]);
  });

  it('finds no open place without a team to come once the byes count, and the two 1 seeds missing without them', () => {
    expect(findReseededPlaceGaps(bracket, byes)).toEqual([]);
    expect(findUnevenReseedGroups(bracket, byes)).toEqual([]);
    expect(findReseededPlaceGaps(bracket).filter((gap) => gap.roundNumber === 2)).toEqual([
      { roundNumber: 2, seedGroupId: null, seedGroupName: null, openPlaces: 8, winnersToCome: 6 },
    ]);
  });

  it('holds a conference entering the Divisional round with three teams, one of which would meet the other conference', () => {
    const withoutNfcBye = byes.filter((bye) => bye.sportEventParticipantId !== 'NFC-1');

    expect(findUnevenReseedGroups(bracket, withoutNfcBye)).toEqual([{ roundNumber: 2, seedGroupId: 'NFC', seedGroupName: 'NFC', teamsToCome: 3 }]);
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
      'match 1 pairs a team of AFC with a team of NFC, but AFC and NFC each have another team of their own left to meet',
      'match 3 pairs a team of NFC with a team of AFC, but NFC and AFC each have another team of their own left to meet',
    ]);
  });

  it('counts each 1 seed once after the Divisional round is set: the same proposal again, and three Wild Card winners still to come, not four', () => {
    const afterWildCard = won(bracket, 1, WILD_CARD_WINNERS);
    const { matchups } = proposeRoundMatchups(afterWildCard, 2, seedOf, byes);
    const set = placed(afterWildCard, 2, matchups);

    expect(proposeRoundMatchups(set, 2, seedOf, byes)).toEqual({ matchups, problems: [] });
    expect(findRoundMatchupProblems(set, 2, matchups, seedOf, byes)).toEqual([]);
    expect(findReseededPlaceGaps(set, byes).filter((gap) => gap.roundNumber === 2).map((gap) => gap.winnersToCome)).toEqual([6]);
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
  // Two groups of six: seeds 1 and 2 wait out the first round, 3 plays 6 and 4 plays 5. No later
  // match has a group of its own: each takes its teams'.
  const slots = reseededSlots();
  const [first, second] = slots.map((slot) => slot.slotId);
  const seats = [
    ...firstRound(first, 'X', [[3, 6], [4, 5]], 1),
    ...firstRound(first, 'Y', [[3, 6], [4, 5]], 3),
    seat(second, 'X', 1, null, null), seat(second, 'X', 2, null, null),
    seat(second, 'Y', 1, null, null), seat(second, 'Y', 2, null, null),
  ];
  const bracket = storedBracket(slots, seats);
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
  it('reads no byes and pairs each group\'s two winners: the new parameter changes nothing', () => {
    const slots = reseededSlots(3);
    const [first] = slots.map((slot) => slot.slotId);
    const seats = [...firstRound(first, 'X', [[1, 4], [2, 3]], 1), ...firstRound(first, 'Y', [[1, 4], [2, 3]], 3)];
    const bracket = storedBracket(slots, seats);
    const afterFirst = won(bracket, 1, new Map([[1, 'X-1'], [2, 'X-3'], [3, 'Y-4'], [4, 'Y-2']]));

    expect(byesOf(slots, seats)).toEqual([]);
    expect(proposeRoundMatchups(afterFirst, 2, seedOf, [])).toEqual(proposeRoundMatchups(afterFirst, 2, seedOf));
    expect(proposeRoundMatchups(afterFirst, 2, seedOf).matchups).toEqual([pair(1, 'X-1', 'X-3'), pair(2, 'Y-2', 'Y-4')]);
  });
});

describe('an NFL bracket pick\'em with byes waiting out Wild Card weekend (#2749)', () => {
  const slots = reseededSlots();
  const bracket = storedBracket(slots, NFL_SEATS);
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

describe('a reseeded bracket whose byes are already placed on their round\'s sides (#2749)', () => {
  it('counts a placed 1 seed with its conference\'s winners to come, so no conference is held as uneven, and judges nothing when a placed team\'s group is unknown', () => {
    const slots = reseededSlots();
    const bracket = storedBracket(slots, NFL_SEATS);
    const byes = byesOf(slots, NFL_SEATS);
    const withByesPlaced = placed(bracket, 2, [pair(1, 'AFC-1', 'AFC-7'), pair(3, 'NFC-1', 'NFC-4')]
      .map((matchup) => ({ ...matchup, sides: matchup.sides.filter((side) => side.sideNumber === 2) })));

    expect(findUnevenReseedGroups(withByesPlaced, byes)).toEqual([]);
    expect(findUnevenReseedGroups(withByesPlaced, [])).toEqual([]);
  });
});

describe('a reseeded bracket whose groups are uneven or absent (#2749)', () => {
  const slots = reseededSlots(3);
  const [first, second] = slots.map((slot) => slot.slotId);

  // X: the 1 seed waits out the first round, 2 plays 5 and 3 plays 4; Y: its 1 and 2 meet.
  const uneven = [
    ...firstRound(first, 'X', [[2, 5], [3, 4]], 1),
    ...firstRound(first, 'Y', [[1, 2]], 3),
    seat(second, 'X', 1, null, null),
  ];
  const unevenBracket = won(storedBracket(slots, uneven), 1, new Map([[1, 'X-2'], [2, 'X-3'], [3, 'Y-1']]));
  const unevenByes = byesOf(slots, uneven);

  it('pairs a group of three\'s best with its worst and sends its middle seed to meet the other group\'s only team', () => {
    expect(proposeRoundMatchups(unevenBracket, 2, seedOf, unevenByes)).toEqual({
      matchups: [pair(1, 'X-1', 'X-3'), pair(2, 'Y-1', 'X-2')],
      problems: [],
    });
  });

  it('refuses the lone team of one group meeting a team of a group that still has two of its own, naming only that group', () => {
    expect(findRoundMatchupProblems(unevenBracket, 2, [pair(1, 'X-1', 'Y-1'), pair(2, 'X-2', 'X-3')], seedOf, unevenByes)).toEqual([
      'match 1 pairs a team of Y with a team of X, but X has another team of its own left to meet',
    ]);
  });

  it('refuses a match with only one side named: the missing side names no team left in the round', () => {
    const oneSided: RoundMatchup = { matchNumber: 1, sides: [{ sideNumber: 2, sportEventParticipantId: 'X-1' }] };

    expect(findRoundMatchupProblems(unevenBracket, 2, [oneSided, pair(2, 'X-2', 'X-3')], seedOf, unevenByes)).toContain(
      'match 1 side 1 names a team that is not left in round 2',
    );
  });

  it('pairs a bracket seated with no groups league-wide, best seed with worst, its bye hosting', () => {
    const ungrouped = [
      ...firstRound(first, 'X', [[2, 5], [3, 4]], 1),
      ...firstRound(first, 'X', [[6, 7]], 3),
      seat(second, 'X', 1, null, null),
    ].map((each) => ({ ...each, seedGroupId: null }));
    const bracket = won(storedBracket(slots, ungrouped), 1, new Map([[1, 'X-2'], [2, 'X-3'], [3, 'X-6']]));
    const byes = byesOf(slots, ungrouped);

    expect(byes).toEqual([{ roundNumber: 2, sportEventParticipantId: 'X-1', seedGroupId: null }]);
    expect(findUnevenReseedGroups(bracket, byes)).toEqual([]);
    expect(proposeRoundMatchups(bracket, 2, seedOf, byes)).toEqual({
      matchups: [pair(1, 'X-1', 'X-6'), pair(2, 'X-2', 'X-3')],
      problems: [],
    });
  });
});

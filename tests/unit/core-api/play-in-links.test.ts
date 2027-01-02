/**
 * A Season's play-in links as a root admin sets them (10h.2f.2): each link's one target, the rule
 * every write is held to, which matches a correction changes, and the advance columns a correction
 * re-applies to an event's stored bracket.
 */
import { expect } from '@jest/globals';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import type { SeasonSlotBracketSeats } from '../../../packages/core-api/src/modules/events/season-slot-seats-reader';
import {
  CompetitionFieldSource,
  MatchStatus,
  PlayInLinkTargetKind,
  PlayInOutcome,
  ProviderPlayoffSeeds,
  SlotKind,
  SlotPairing,
  type BracketSeat,
  type PlayInLink,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import {
  changedPlayInMatches,
  playInAdvancesOf,
  playInLinkOf,
  playInLinkProblem,
  type PlayInLinkInput,
} from '../../../packages/core-api/src/modules/events/play-in-links';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';
import { competitionSlot } from '../../support/competition-slots';

const PI = 'play-in';
const R1 = 'first-round';
const { WINNER, LOSER } = PlayInOutcome;

function seat(seatId: string, slotId: string, matchNumber: number | null, startingSideNumber: number | null, participantId: string | null = null): BracketSeat {
  return { seatId, slotId, seedGroupId: slotId === PI ? null : 'region', seed: slotId === PI ? null : 16, matchNumber, startingSideNumber, participantId, teamSetAt: null };
}

/**
 * A play-in slot: match 1 has a seat on each side, match 2 a seat on side 1 only, and match 3 no
 * seat. The first round: the 1 seed holds its seat, the 16 seat and the 8 seat wait for play-in
 * winners, and one seat starts in no match.
 */
const SEATS = [
  seat('pi-1-1', PI, 1, 1), seat('pi-1-2', PI, 1, 2), seat('pi-2-1', PI, 2, 1),
  seat('r1-1', R1, 1, 1, 'top-seed'), seat('r1-16', R1, 1, 2), seat('r1-8', R1, 2, 1), seat('r1-none', R1, null, null),
];

function slotData(overrides: Partial<SeasonSlotBracketSeats> = {}): SeasonSlotBracketSeats {
  return {
    seasonSlotId: PI,
    sportLeagueId: 'league',
    slotKind: SlotKind.PLAY_IN,
    competitionSlots: [competitionSlot(PI, SlotKind.PLAY_IN), competitionSlot(R1, SlotKind.ROUND_OF_64)],
    playInLinks: [],
    event: null,
    sportLeagueSeasonCompetitionId: 'season-competition',
    sportLeagueCompetitionId: 'competition',
    seats: SEATS,
    seedGroups: [],
    teams: [],
    providerSeeds: ProviderPlayoffSeeds.NOT_SENT,
    providerSeasonId: null,
    seasonGroupSeatIds: new Set(),
    provider: null,
    providerGroupValues: new Map(),
    providerGroupValuesOfOtherCompetitions: new Set(),
    ...overrides,
  };
}

const toSeat = (matchNumber: number, seatId: string, outcome: PlayInOutcome = WINNER): PlayInLink => ({ slotId: PI, matchNumber, outcome, target: { kind: PlayInLinkTargetKind.SEAT, seatId } });
const toSide = (matchNumber: number, to: number, sideNumber: number, outcome: PlayInOutcome = WINNER): PlayInLink => ({ slotId: PI, matchNumber, outcome, target: { kind: PlayInLinkTargetKind.SIDE, matchNumber: to, sideNumber } });
const input = (overrides: Partial<PlayInLinkInput>): PlayInLinkInput => ({ matchNumber: 1, outcome: WINNER, toSeatId: null, toMatchNumber: null, toSideNumber: null, ...overrides });

describe('playInLinkOf', () => {
  it('reads a link to a seat, and a link to a match and side, each with its one target', () => {
    expect(playInLinkOf(PI, input({ toSeatId: 'r1-16' }))).toEqual(toSeat(1, 'r1-16'));
    expect(playInLinkOf(PI, input({ outcome: LOSER, toMatchNumber: 3, toSideNumber: 2 }))).toEqual(toSide(1, 3, 2, LOSER));
  });

  it('refuses a link with no target, both targets, a match with no side, or a loser sent to a seat, as PLAY_IN_LINK_TARGET_INVALID', () => {
    for (const bad of [
      input({}),
      input({ toSeatId: 'r1-16', toMatchNumber: 3, toSideNumber: 1 }),
      input({ toMatchNumber: 3 }),
      input({ toSideNumber: 1 }),
      input({ outcome: LOSER, toSeatId: 'r1-16' }),
    ]) {
      expect(playInLinkOf(PI, bad)).toEqual(expect.objectContaining({ code: 'PLAY_IN_LINK_TARGET_INVALID' }));
    }
  });
});

describe('playInLinkProblem', () => {
  const codeOf = (links: PlayInLink[], data = slotData()) => playInLinkProblem(data, links)?.code ?? null;

  it('lets stand winners sent to empty first-round seats and to an open side of another play-in match, and no links at all', () => {
    expect(codeOf([toSeat(1, 'r1-16'), toSide(2, 3, 1), toSide(2, 3, 2, LOSER), toSeat(3, 'r1-8')])).toBeNull();
    expect(codeOf([])).toBeNull();
  });

  it('refuses links on a slot that is not a play-in slot', () => {
    expect(codeOf([toSeat(1, 'r1-16')], slotData({ slotKind: SlotKind.ROUND_OF_64 }))).toBe('PLAY_IN_LINK_SLOT_NOT_PLAY_IN');
  });

  it('refuses a match\'s winner linked twice, and a link from a match the slot does not have', () => {
    expect(codeOf([toSeat(1, 'r1-16'), toSeat(1, 'r1-8')])).toBe('PLAY_IN_LINK_LISTED_TWICE');
    expect(codeOf([toSeat(9, 'r1-16')])).toBe('PLAY_IN_LINK_MATCH_NOT_IN_SLOT');
  });

  it('refuses a side a seat starts on, and a side of the link\'s own match', () => {
    expect(codeOf([toSide(2, 1, 1)])).toBe('PLAY_IN_LINK_SIDE_NOT_OPEN');
    expect(codeOf([toSide(2, 2, 2)])).toBe('PLAY_IN_LINK_SIDE_NOT_OPEN');
  });

  it('refuses a seat that is unknown, a play-in seat, a seat of a slot with no kind, or one starting in no match, and a seat holding a team', () => {
    expect(codeOf([toSeat(1, 'nowhere')])).toBe('PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    expect(codeOf([toSeat(1, 'pi-2-1')])).toBe('PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    expect(codeOf([toSeat(1, 'r1-none')])).toBe('PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    expect(codeOf([toSeat(1, 'r1-16')], slotData({ competitionSlots: [competitionSlot(PI, SlotKind.PLAY_IN)] }))).toBe('PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND');
    expect(codeOf([toSeat(1, 'r1-1')])).toBe('PLAY_IN_LINK_SEAT_TAKEN');
  });

  it('refuses two links filling one seat, or one side', () => {
    expect(codeOf([toSeat(1, 'r1-16'), toSeat(2, 'r1-16')])).toBe('PLAY_IN_LINK_TARGET_TAKEN');
    expect(codeOf([toSide(1, 3, 1), toSide(2, 3, 1)])).toBe('PLAY_IN_LINK_TARGET_TAKEN');
  });

  it('refuses a seat another play-in slot of the Season competition already links a winner to, and lets the slot replace its own link to it', () => {
    const otherSlots = { slotId: 'other-play-in', matchNumber: 1, outcome: WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'r1-16' } } as const;
    expect(codeOf([toSeat(1, 'r1-16')], slotData({ playInLinks: [otherSlots] }))).toBe('PLAY_IN_LINK_TARGET_TAKEN');
    expect(codeOf([toSeat(1, 'r1-8')], slotData({ playInLinks: [otherSlots] }))).toBeNull();
    expect(codeOf([toSeat(1, 'r1-16')], slotData({ playInLinks: [toSeat(3, 'r1-16')] }))).toBeNull();
  });

  it('refuses links that lead from a match back to itself', () => {
    expect(codeOf([toSide(2, 3, 1), toSide(3, 2, 2)])).toBe('PLAY_IN_LINK_CYCLE');
  });
});

describe('changedPlayInMatches', () => {
  it('names each of the slot\'s matches whose winner or loser target was added, dropped or moved, and none of another slot', () => {
    const before = [toSeat(1, 'r1-16'), toSeat(2, 'r1-8'), toSide(3, 2, 2), { ...toSeat(1, 'x'), slotId: 'other' }];
    const after = [toSeat(1, 'r1-16'), toSeat(2, 'r1-16'), toSide(3, 2, 2, LOSER)];

    expect(changedPlayInMatches(PI, before, after)).toEqual(new Set([2, 3]));
    expect(changedPlayInMatches(PI, before, before)).toEqual(new Set());
    expect(changedPlayInMatches(PI, [toSide(3, 2, 2)], [toSide(3, 2, 1)])).toEqual(new Set([3]));
  });
});

describe('playInAdvancesOf', () => {
  const eventSeats: EventBracketSeats = {
    rounds: [
      { roundNumber: 1, seasonSlotId: PI, kindDefinition: kindDefinitionOf(SlotKind.PLAY_IN), pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: R1, kindDefinition: kindDefinitionOf(SlotKind.ROUND_OF_64), pairing: SlotPairing.FIXED },
    ],
    seats: SEATS,
    seedGroups: [],
    fieldSource: CompetitionFieldSource.SEATS,
    playInLinks: [],
  };
  const match = (id: string, roundNumber: number, matchNumber: number, status = MatchStatus.SCHEDULED) => ({ id, roundNumber, matchNumber, status }) as SportEventRoundMatchResults;
  const stored = [match('pi-1', 1, 1), match('pi-2', 1, 2), match('pi-3', 1, 3), match('r1-m1', 2, 1), match('r1-m2', 2, 2)];
  const draft = { isDraft: true, seats: eventSeats };
  const released = { isDraft: false, seats: eventSeats };

  it('points each changed match\'s winner at the match and side its seat starts on, a side link at that side, and an unlinked outcome at nothing', () => {
    const links = [toSeat(1, 'r1-16'), toSide(2, 3, 2), toSide(2, 3, 1, LOSER)];

    expect(playInAdvancesOf(PI, draft, stored, new Set([1, 2, 3]), links)).toEqual([
      { sportEventRoundMatchId: 'pi-1', advancesToMatchId: 'r1-m1', advancesToSideNumber: 2, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null },
      { sportEventRoundMatchId: 'pi-2', advancesToMatchId: 'pi-3', advancesToSideNumber: 2, loserAdvancesToMatchId: 'pi-3', loserAdvancesToSideNumber: 1 },
      { sportEventRoundMatchId: 'pi-3', advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null },
    ]);
  });

  it('leaves an unchanged match alone, and writes nothing for a slot the event does not play', () => {
    expect(playInAdvancesOf(PI, draft, stored, new Set([2]), [toSeat(1, 'r1-16'), toSeat(2, 'r1-8')])).toEqual([
      expect.objectContaining({ sportEventRoundMatchId: 'pi-2', advancesToMatchId: 'r1-m2', advancesToSideNumber: 1 }),
    ]);
    expect(playInAdvancesOf('another-slot', draft, stored, new Set([1]), [])).toEqual([]);
  });

  it('refuses a change to a decided play-in match', () => {
    const decided = stored.map((each) => (each.id === 'pi-1' ? { ...each, status: MatchStatus.COMPLETED } : each));

    expect(playInAdvancesOf(PI, draft, decided, new Set([1]), [toSeat(1, 'r1-8')])).toEqual({ kind: 'DECIDED', matchNumber: 1 });
  });

  it('skips a target with no stored match on a draft, for its next field sync, and refuses it on a released event', () => {
    const noFirstRound = stored.filter((each) => each.roundNumber === 1 && each.matchNumber !== 3);

    for (const links of [[toSeat(1, 'r1-16')], [toSide(1, 3, 1)], [toSeat(1, 'unknown')], [toSeat(1, 'r1-none')]]) {
      expect(playInAdvancesOf(PI, draft, noFirstRound, new Set([1]), links)).toEqual([]);
      expect(playInAdvancesOf(PI, released, noFirstRound, new Set([1]), links)).toEqual({ kind: 'TARGET_NOT_STORED', matchNumber: 1 });
    }
  });
});

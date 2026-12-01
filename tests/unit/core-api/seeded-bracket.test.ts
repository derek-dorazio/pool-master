/**
 * A postseason event's bracket from its Season's seats (#2182): which team the feed's seeds put in
 * each seat, and the seats laid onto the event's rounds as the bracket it loads.
 */
import { expect } from '@jest/globals';
import type { EventBracketSeats, SeasonSlotBracketSeats } from '@poolmaster/shared/db';
import { HomeAway, SlotKind, SlotPairing, type BracketSeat } from '@poolmaster/shared/domain';
import { seasonSeatChangeProblem, seatTeamsFromField, seededBracketOf, withSeatTeams } from '../../../packages/core-api/src/modules/events/seeded-bracket';

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number | null, startingSideNumber: number | null, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId };
}

/** A four-team, two-conference playoff: each conference's 1 v 2 in the semifinal, the winners in the final. */
function playoff(seats: BracketSeat[] = [seat('SF', 'EAST', 1, 1, 1), seat('SF', 'EAST', 2, 1, 2), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]): EventBracketSeats {
  return {
    rounds: [
      { roundNumber: 1, seasonSlotId: 'SF', slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: 'F', slotKind: SlotKind.FINAL, pairing: SlotPairing.FIXED },
    ],
    seats,
    seedGroups: [{ id: 'EAST', name: 'Eastern Conference', conferenceId: 'conf-east' }, { id: 'WEST', name: 'Western Conference', conferenceId: 'conf-west' }],
    teamConferences: [
      { participantId: 'bos', conferenceId: 'conf-east' }, { participantId: 'nyk', conferenceId: 'conf-east' },
      { participantId: 'okc', conferenceId: 'conf-west' }, { participantId: 'den', conferenceId: 'conf-west' },
    ],
  };
}

const FIELD = [
  { id: 'row-bos', participantId: 'bos', seedNumber: 1 }, { id: 'row-nyk', participantId: 'nyk', seedNumber: 2 },
  { id: 'row-okc', participantId: 'okc', seedNumber: 1 }, { id: 'row-den', participantId: 'den', seedNumber: 2 },
];

describe('seatTeamsFromField', () => {
  it('puts each field team the feed seeded into the seat of its seed in its own conference\'s group', () => {
    expect(seatTeamsFromField(playoff(), FIELD)).toEqual([
      { seatId: 'SF-EAST-1', participantId: 'bos' }, { seatId: 'SF-EAST-2', participantId: 'nyk' },
      { seatId: 'SF-WEST-1', participantId: 'okc' }, { seatId: 'SF-WEST-2', participantId: 'den' },
    ]);
  });

  it('changes nothing for a seat that already holds its seeded team, and keeps a seat whose seed no field team holds', () => {
    const data = playoff([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1, 'okc'), seat('SF', 'WEST', 2, 2, 2, 'den')]);
    expect(seatTeamsFromField(data, FIELD.filter((row) => row.participantId !== 'den').map((row) => ({ ...row })))).toEqual([]);
    expect(seatTeamsFromField(data, FIELD.map((row) => ({ id: row.id, participantId: row.participantId })))).toEqual([]);
  });

  it('clears a seat whose team the feed has moved to another seed, so the team never holds two seats of one slot', () => {
    const data = playoff([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2)]);
    expect(seatTeamsFromField(data, [{ id: 'row-bos', participantId: 'bos', seedNumber: 2 }])).toEqual([
      { seatId: 'SF-EAST-1', participantId: null }, { seatId: 'SF-EAST-2', participantId: 'bos' },
    ]);
  });

  it('clears a seat whose team the feed seeds in another conference, and keeps a seated team the feed gives no seed', () => {
    const data = playoff([seat('SF', 'EAST', 1, 1, 1, 'okc'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(seatTeamsFromField(data, [{ id: 'row-okc', participantId: 'okc', seedNumber: 1 }, { id: 'row-nyk', participantId: 'nyk' }])).toEqual([
      { seatId: 'SF-EAST-1', participantId: null }, { seatId: 'SF-WEST-1', participantId: 'okc' },
    ]);
  });

  it('seats any Season team of the field with the seed in a league-wide group, and none when two teams claim it', () => {
    const data: EventBracketSeats = { ...playoff([seat('SF', 'ALL', 1, 1, 1)]), seedGroups: [{ id: 'ALL', name: 'League', conferenceId: null }] };
    expect(seatTeamsFromField(data, [{ id: 'row-okc', participantId: 'okc', seedNumber: 1 }])).toEqual([{ seatId: 'SF-ALL-1', participantId: 'okc' }]);
    expect(seatTeamsFromField(data, FIELD)).toEqual([]);
  });

  it('seats no field team that is not one of the Season\'s teams, even in a league-wide group, since a seat holds only a Season team', () => {
    const data: EventBracketSeats = { ...playoff([seat('SF', 'ALL', 1, 1, 1)]), seedGroups: [{ id: 'ALL', name: 'League', conferenceId: null }] };
    expect(seatTeamsFromField(data, [{ id: 'row-mia', participantId: 'mia', seedNumber: 1 }])).toEqual([]);
  });
});

describe('seededBracketOf', () => {
  it('lays the seats onto the event\'s rounds: each seated side its team\'s field row, the better seed hosting, winners linked into the final and each match named by its group', () => {
    const data = playoff();
    const built = seededBracketOf(data, withSeatTeams(data.seats, seatTeamsFromField(data, FIELD)), FIELD, new Set([2]));
    if (!('bracket' in built)) throw new Error('Expected a bracket');
    expect(built.bracket).toEqual([
      {
        roundNumber: 1, matchNumber: 1, isNeutralSite: false, scheduledDate: null, regionLabel: 'Eastern Conference',
        sides: [{ sideNumber: 1, sportEventParticipantId: 'row-bos', homeAway: HomeAway.HOME }, { sideNumber: 2, sportEventParticipantId: 'row-nyk', homeAway: HomeAway.AWAY }],
        advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 1 },
      },
      {
        roundNumber: 1, matchNumber: 2, isNeutralSite: false, scheduledDate: null, regionLabel: 'Western Conference',
        sides: [{ sideNumber: 1, sportEventParticipantId: 'row-okc', homeAway: HomeAway.HOME }, { sideNumber: 2, sportEventParticipantId: 'row-den', homeAway: HomeAway.AWAY }],
        advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 2 },
      },
      {
        roundNumber: 2, matchNumber: 1, isNeutralSite: true, scheduledDate: null, regionLabel: null,
        sides: [{ sideNumber: 1, sportEventParticipantId: null, homeAway: HomeAway.NONE }, { sideNumber: 2, sportEventParticipantId: null, homeAway: HomeAway.NONE }],
        advancesTo: null,
      },
    ]);
  });

  it('leaves a seat\'s side empty while no team holds it', () => {
    const data = playoff();
    const built = seededBracketOf(data, data.seats, FIELD, new Set());
    if (!('bracket' in built)) throw new Error('Expected a bracket');
    expect(built.bracket.flatMap((match) => match.sides.map((side) => side.sportEventParticipantId))).toEqual([null, null, null, null, null, null]);
  });

  it('answers the problems, and no bracket, for seats whose shape the rule cannot read', () => {
    const data = playoff([seat('SF', 'EAST', 1, 1, 1)]);
    expect(seededBracketOf(data, data.seats, FIELD, new Set())).toEqual({ problems: [{ kind: 'NEITHER_RATIO', slotId: 'SF', matchNumber: null }] });
  });
});

describe('a root admin\'s Season seats (#2182, #2053)', () => {
  /** SF's seats as the Season route reads them, before any event plays the slot. */
  const season = (seats: BracketSeat[] = playoff().seats, seedGroups = playoff().seedGroups): SeasonSlotBracketSeats => ({
    seasonSlotId: 'SF',
    sportLeagueId: 'league',
    event: null,
    seats,
    seedGroups,
    teams: [
      { participantId: 'bos', name: 'Boston', conferenceId: 'conf-east' }, { participantId: 'nyk', name: 'New York', conferenceId: 'conf-east' },
      { participantId: 'okc', name: 'Oklahoma City', conferenceId: 'conf-west' }, { participantId: 'den', name: 'Denver', conferenceId: 'conf-west' },
    ],
  });

  it('accepts seats set to Season teams of their groups, and a seat emptied', () => {
    expect(seasonSeatChangeProblem(season(), [{ seatId: 'SF-EAST-1', participantId: 'bos' }, { seatId: 'SF-WEST-2', participantId: null }])).toBeNull();
  });

  it('refuses a seat of another slot, a team that is not one of the Season\'s, and a team outside the seat\'s conference', () => {
    const data = season([...playoff().seats, seat('F', 'EAST', 3, 1, 1)]);
    expect(seasonSeatChangeProblem(data, [{ seatId: 'F-EAST-3', participantId: 'bos' }])?.code).toBe('BRACKET_SEAT_NOT_IN_SLOT');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'missing', participantId: null }])?.code).toBe('BRACKET_SEAT_NOT_IN_SLOT');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'SF-EAST-1', participantId: 'mia' }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_SEASON');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'SF-EAST-1', participantId: 'okc' }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_GROUP');
  });

  it('refuses a team that would hold two of the competition\'s seats, counting the seats it leaves alone, and takes a swap made in one change', () => {
    const held = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-2', participantId: 'bos' }])?.code).toBe('BRACKET_SEAT_TEAM_TAKEN');
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-1', participantId: 'nyk' }, { seatId: 'SF-EAST-2', participantId: 'bos' }])).toBeNull();
  });
});

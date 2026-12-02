/**
 * A postseason event's bracket from its Season's seats (#2182): which seats a provider's seeds fill
 * when a root admin loads them, a root admin's seat changes, and the seats laid onto the event's
 * rounds as the bracket it loads.
 */
import { expect } from '@jest/globals';
import type { EventBracketSeats, EventSeedGroup, SeasonSeedGroup, SeasonSlotBracketSeats } from '@poolmaster/shared/db';
import { CompetitionFieldSource, HomeAway, ProviderPlayoffSeeds, SlotKind, SlotPairing, type BracketSeat } from '@poolmaster/shared/domain';
import { providerSeedChanges, seasonSeatChangeProblem, seededBracketOf } from '../../../packages/core-api/src/modules/events/seeded-bracket';

/** When the seats' teams were set: Selection Sunday. */
const SEATED_AT = new Date('2025-12-07T17:00:00Z');

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number | null, startingSideNumber: number | null, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId, teamSetAt: participantId === null ? null : SEATED_AT };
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
    fieldSource: CompetitionFieldSource.FEED,
    playInLinks: [],
  };
}

const FIELD = [
  { id: 'row-bos', participantId: 'bos', seedNumber: 1 }, { id: 'row-nyk', participantId: 'nyk', seedNumber: 2 },
  { id: 'row-okc', participantId: 'okc', seedNumber: 1 }, { id: 'row-den', participantId: 'den', seedNumber: 2 },
];

/** An event's seed group as the Season route reads it: none of these takes a Season name. */
function seasonGroupOf(group: EventSeedGroup): SeasonSeedGroup {
  return { ...group, code: group.id, namedPerSeason: false, seasonName: null };
}

describe('seededBracketOf', () => {
  it('lays the seats onto the event\'s rounds: each seated side its team\'s field row set when its seat was, the better seed hosting, winners linked into the final and each match named by its group', () => {
    const data = playoff([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1, 'okc'), seat('SF', 'WEST', 2, 2, 2, 'den')]);
    const built = seededBracketOf(data, data.seats, FIELD, new Set([2]));
    if (!('bracket' in built)) throw new Error('Expected a bracket');
    expect(built.bracket).toEqual([
      {
        roundNumber: 1, matchNumber: 1, isNeutralSite: false, scheduledDate: null, seedGroupId: 'EAST',
        sides: [{ sideNumber: 1, sportEventParticipantId: 'row-bos', homeAway: HomeAway.HOME, teamSetAt: SEATED_AT }, { sideNumber: 2, sportEventParticipantId: 'row-nyk', homeAway: HomeAway.AWAY, teamSetAt: SEATED_AT }],
        advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 1 }, loserAdvancesTo: null,
      },
      {
        roundNumber: 1, matchNumber: 2, isNeutralSite: false, scheduledDate: null, seedGroupId: 'WEST',
        sides: [{ sideNumber: 1, sportEventParticipantId: 'row-okc', homeAway: HomeAway.HOME, teamSetAt: SEATED_AT }, { sideNumber: 2, sportEventParticipantId: 'row-den', homeAway: HomeAway.AWAY, teamSetAt: SEATED_AT }],
        advancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 2 }, loserAdvancesTo: null,
      },
      {
        roundNumber: 2, matchNumber: 1, isNeutralSite: true, scheduledDate: null, seedGroupId: null,
        sides: [{ sideNumber: 1, sportEventParticipantId: null, homeAway: HomeAway.NONE, teamSetAt: null }, { sideNumber: 2, sportEventParticipantId: null, homeAway: HomeAway.NONE, teamSetAt: null }],
        advancesTo: null, loserAdvancesTo: null,
      },
    ]);
  });

  it('links each semifinal\'s loser to its side of the third-place round when the competition has one, by round number', () => {
    const data: EventBracketSeats = {
      ...playoff(),
      rounds: [
        { roundNumber: 1, seasonSlotId: 'SF', slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED },
        { roundNumber: 2, seasonSlotId: '3P', slotKind: SlotKind.THIRD_PLACE, pairing: SlotPairing.FIXED },
        { roundNumber: 3, seasonSlotId: 'F', slotKind: SlotKind.FINAL, pairing: SlotPairing.FIXED },
      ],
    };
    const built = seededBracketOf(data, data.seats, FIELD, new Set());
    if (!('bracket' in built)) throw new Error('Expected a bracket');
    expect(built.bracket.map(({ roundNumber, matchNumber, advancesTo, loserAdvancesTo }) => ({ roundNumber, matchNumber, advancesTo, loserAdvancesTo }))).toEqual([
      { roundNumber: 1, matchNumber: 1, advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: 1 }, loserAdvancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 1 } },
      { roundNumber: 1, matchNumber: 2, advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: 2 }, loserAdvancesTo: { roundNumber: 2, matchNumber: 1, sideNumber: 2 } },
      { roundNumber: 3, matchNumber: 1, advancesTo: null, loserAdvancesTo: null },
      { roundNumber: 2, matchNumber: 1, advancesTo: null, loserAdvancesTo: null },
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
    slotKind: SlotKind.SEMIFINAL,
    slotKinds: new Map([['SF', SlotKind.SEMIFINAL]]),
    playInLinks: [],
    event: null,
    sportLeagueSeasonCompetitionId: 'season-competition',
    sportLeagueCompetitionId: 'competition',
    seats,
    seedGroups: seedGroups.map(seasonGroupOf),
    teams: [
      { participantId: 'bos', name: 'Boston', conferenceId: 'conf-east', feedId: '2' }, { participantId: 'nyk', name: 'New York', conferenceId: 'conf-east', feedId: '20' },
      { participantId: 'okc', name: 'Oklahoma City', conferenceId: 'conf-west', feedId: '21' }, { participantId: 'den', name: 'Denver', conferenceId: 'conf-west', feedId: null },
    ],
    providerSeeds: ProviderPlayoffSeeds.SENT,
    providerSeasonId: '2025',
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

  it('reads a Season team with no conference as in none: a league-wide group\'s seat takes it, a conference group\'s refuses it', () => {
    const leagueWide = { id: 'LEAGUE', name: 'League', conferenceId: null };
    const clubs = { ...season([seat('SF', 'LEAGUE', 1, 1, 1), seat('SF', 'EAST', 1, 2, 1)], [leagueWide, playoff().seedGroups[0]]), teams: [{ participantId: 'ars', name: 'Arsenal', conferenceId: null, feedId: '3' }] };
    expect(seasonSeatChangeProblem(clubs, [{ seatId: 'SF-LEAGUE-1', participantId: 'ars' }])).toBeNull();
    expect(seasonSeatChangeProblem(clubs, [{ seatId: 'SF-EAST-1', participantId: 'ars' }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_GROUP');
  });

  it('refuses a team that would hold two of the competition\'s seats, counting the seats it leaves alone, and takes a swap made in one change', () => {
    const held = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-2', participantId: 'bos' }])?.code).toBe('BRACKET_SEAT_TEAM_TAKEN');
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-1', participantId: 'nyk' }, { seatId: 'SF-EAST-2', participantId: 'bos' }])).toBeNull();
  });
});

describe('a provider\'s seeds loaded into a Season slot\'s seats (10h.2c.4)', () => {
  const teams = [
    { participantId: 'bos', name: 'Boston', conferenceId: 'conf-east', feedId: 'f-bos' }, { participantId: 'nyk', name: 'New York', conferenceId: 'conf-east', feedId: 'f-nyk' },
    { participantId: 'okc', name: 'Oklahoma City', conferenceId: 'conf-west', feedId: 'f-okc' }, { participantId: 'den', name: 'Denver', conferenceId: 'conf-west', feedId: 'f-den' },
  ];
  const slot = (seats: BracketSeat[] = playoff().seats, seedGroups = playoff().seedGroups): SeasonSlotBracketSeats => ({
    seasonSlotId: 'SF', sportLeagueId: 'league', slotKind: SlotKind.SEMIFINAL, slotKinds: new Map([['SF', SlotKind.SEMIFINAL]]), playInLinks: [], event: null, sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seats, seedGroups: seedGroups.map(seasonGroupOf), teams, providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2025',
  });

  it('puts each seeded team into the slot\'s seat of its seed in its own conference\'s group', () => {
    const seeds = [{ externalId: 'f-bos', seed: 1 }, { externalId: 'f-nyk', seed: 2 }, { externalId: 'f-okc', seed: 1 }, { externalId: 'f-den', seed: 2 }];
    expect(providerSeedChanges(slot(), seeds)).toEqual([
      { seatId: 'SF-EAST-1', participantId: 'bos' }, { seatId: 'SF-EAST-2', participantId: 'nyk' },
      { seatId: 'SF-WEST-1', participantId: 'okc' }, { seatId: 'SF-WEST-2', participantId: 'den' },
    ]);
  });

  it('leaves alone a seat the provider seeds nowhere, and changes nothing for a seat that already holds its seeded team', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(providerSeedChanges(data, [{ externalId: 'f-bos', seed: 1 }, { externalId: 'f-okc', seed: 1 }])).toEqual([{ seatId: 'SF-WEST-1', participantId: 'okc' }]);
  });

  it('moves a team the provider seeds into another seat, emptying the seat it held, and takes a swap of two seats', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1, 'okc'), seat('SF', 'WEST', 2, 2, 2)]);
    expect(providerSeedChanges(data, [{ externalId: 'f-okc', seed: 2 }])).toEqual([{ seatId: 'SF-WEST-2', participantId: 'okc' }, { seatId: 'SF-WEST-1', participantId: null }]);
    expect(providerSeedChanges(data, [{ externalId: 'f-bos', seed: 2 }, { externalId: 'f-nyk', seed: 1 }])).toEqual([
      { seatId: 'SF-EAST-2', participantId: 'bos' }, { seatId: 'SF-EAST-1', participantId: 'nyk' },
    ]);
  });

  it('leaves out a seed for a team that is not one of the Season\'s, a seed no seat of the slot has, and a team seeded outside its conference\'s group', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1), seat('SF', 'EAST', 2, 1, 2)], [playoff().seedGroups[0]]);
    expect(providerSeedChanges(data, [{ externalId: 'f-mia', seed: 1 }, { externalId: 'f-bos', seed: 7 }, { externalId: 'f-okc', seed: 2 }])).toEqual([]);
  });

  it('leaves out a league-wide seat that two seeds name, and a team that holds a seat of another slot', () => {
    const league = [{ id: 'ALL', name: 'League', conferenceId: null }];
    expect(providerSeedChanges(slot([seat('SF', 'ALL', 1, 1, 1), seat('SF', 'ALL', 2, 1, 2)], league), [{ externalId: 'f-bos', seed: 1 }, { externalId: 'f-okc', seed: 1 }, { externalId: 'f-nyk', seed: 2 }]))
      .toEqual([{ seatId: 'SF-ALL-2', participantId: 'nyk' }]);
    expect(providerSeedChanges(slot([seat('SF', 'ALL', 2, 1, 2), seat('F', 'ALL', 1, 1, 1, 'bos')], league), [{ externalId: 'f-bos', seed: 2 }])).toEqual([]);
  });
});

/**
 * A postseason event's bracket from its Season's seats (#2182): which seats a provider's seeds fill
 * when a root admin loads them, a root admin's seat changes, and the seats laid onto the event's
 * rounds as the bracket it loads.
 */
import { expect } from '@jest/globals';
import type { EventSeedGroup, SeasonSeedGroup } from '@poolmaster/shared/db';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import type { SeasonSlotBracketSeats } from '../../../packages/core-api/src/modules/events/season-slot-seats-reader';
import { CompetitionFieldSource, HomeAway, PlayInLinkTargetKind, PlayInOutcome, ProviderCode, ProviderPlayoffSeeds, SlotKind, SlotPairing, type BracketSeat } from '@poolmaster/shared/domain';
import { providerSeedChanges, seasonBracketOf, seasonSeatChangeProblem, seatChoicesOf, seededBracketOf, withSeatGroups } from '../../../packages/core-api/src/modules/events/seeded-bracket';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';
import { competitionSlot } from '../../support/competition-slots';

/** When the seats' teams were set: Selection Sunday. */
const SEATED_AT = new Date('2025-12-07T17:00:00Z');

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number | null, startingSideNumber: number | null, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId, teamSetAt: participantId === null ? null : SEATED_AT };
}

/** A four-team, two-conference playoff: each conference's 1 v 2 in the semifinal, the winners in the final. */
function playoff(seats: BracketSeat[] = [seat('SF', 'EAST', 1, 1, 1), seat('SF', 'EAST', 2, 1, 2), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]): EventBracketSeats {
  return {
    rounds: [
      { roundNumber: 1, seasonSlotId: 'SF', kindDefinition: kindDefinitionOf(SlotKind.SEMIFINAL), pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: 'F', kindDefinition: kindDefinitionOf(SlotKind.FINAL), pairing: SlotPairing.FIXED },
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
        { roundNumber: 1, seasonSlotId: 'SF', kindDefinition: kindDefinitionOf(SlotKind.SEMIFINAL), pairing: SlotPairing.FIXED },
        { roundNumber: 2, seasonSlotId: '3P', kindDefinition: kindDefinitionOf(SlotKind.THIRD_PLACE), pairing: SlotPairing.FIXED },
        { roundNumber: 3, seasonSlotId: 'F', kindDefinition: kindDefinitionOf(SlotKind.FINAL), pairing: SlotPairing.FIXED },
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
  const season = (seats: BracketSeat[] = playoff().seats, seedGroups = playoff().seedGroups, seasonGroupSeatIds: ReadonlySet<string> = new Set()): SeasonSlotBracketSeats => ({
    seasonSlotId: 'SF',
    sportLeagueId: 'league',
    slotKind: SlotKind.SEMIFINAL,
    competitionSlots: [competitionSlot('SF', SlotKind.SEMIFINAL)],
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
    seasonGroupSeatIds,
    provider: { id: 'provider', code: ProviderCode.BALLDONTLIE },
    providerGroupValues: new Map(), providerGroupValuesOfOtherCompetitions: new Set(),
  });

  it('accepts seats set to Season teams of their groups, and a seat emptied', () => {
    expect(seasonSeatChangeProblem(season(), [{ seatId: 'SF-EAST-1', participantId: 'bos', seedGroupId: null }, { seatId: 'SF-WEST-2', participantId: null, seedGroupId: null }])).toBeNull();
  });

  it('refuses a seat of another slot, a team that is not one of the Season\'s, and a team outside the seat\'s conference', () => {
    const data = season([...playoff().seats, seat('F', 'EAST', 3, 1, 1)]);
    expect(seasonSeatChangeProblem(data, [{ seatId: 'F-EAST-3', participantId: 'bos', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_NOT_IN_SLOT');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'missing', participantId: null, seedGroupId: null }])?.code).toBe('BRACKET_SEAT_NOT_IN_SLOT');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'SF-EAST-1', participantId: 'mia', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_SEASON');
    expect(seasonSeatChangeProblem(data, [{ seatId: 'SF-EAST-1', participantId: 'okc', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_GROUP');
  });

  it('reads a Season team with no conference as in none: a league-wide group\'s seat takes it, a conference group\'s refuses it', () => {
    const leagueWide = { id: 'LEAGUE', name: 'League', conferenceId: null };
    const clubs = { ...season([seat('SF', 'LEAGUE', 1, 1, 1), seat('SF', 'EAST', 1, 2, 1)], [leagueWide, playoff().seedGroups[0]]), teams: [{ participantId: 'ars', name: 'Arsenal', conferenceId: null, feedId: '3' }] };
    expect(seasonSeatChangeProblem(clubs, [{ seatId: 'SF-LEAGUE-1', participantId: 'ars', seedGroupId: null }])).toBeNull();
    expect(seasonSeatChangeProblem(clubs, [{ seatId: 'SF-EAST-1', participantId: 'ars', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_GROUP');
  });

  it('refuses a team that would hold two of the competition\'s seats, counting the seats it leaves alone, and takes a swap made in one change', () => {
    const held = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-2', participantId: 'bos', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_TEAM_TAKEN');
    expect(seasonSeatChangeProblem(held, [{ seatId: 'SF-EAST-1', participantId: 'nyk', seedGroupId: null }, { seatId: 'SF-EAST-2', participantId: 'bos', seedGroupId: null }])).toBeNull();
  });

  /** Each of the slot's seats with the ids of the teams it offers. */
  const offered = (data: SeasonSlotBracketSeats): [string, string[]][] => [...seatChoicesOf(data)].map(([seatId, { choices }]) => [seatId, choices.map((team) => team.participantId)]);

  it('offers each seat its conference\'s Season teams that hold no other seat of the competition, and the team it holds itself (#3295)', () => {
    // Boston holds the east 1 seat; Denver holds a seat of the final, another slot of the competition.
    const data = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2), seat('F', 'WEST', 3, 1, 1, 'den')]);
    expect(offered(data)).toEqual([['SF-EAST-1', ['bos', 'nyk']], ['SF-EAST-2', ['nyk']], ['SF-WEST-1', ['okc']], ['SF-WEST-2', ['okc']]]);
    // Every choice offered is one the write takes.
    for (const [seatId, teams] of offered(data)) {
      for (const participantId of teams) expect(seasonSeatChangeProblem(data, [{ seatId, participantId, seedGroupId: null }])).toBeNull();
    }
  });

  it('offers a seat whose group the Season sets any free Season team, whatever group it holds now, and a seat a play-in link fills none', () => {
    const data = {
      ...season([seat('SF', 'EAST', 1, 1, 1), seat('SF', 'EAST', 2, 1, 2), seat('SF', 'WEST', 1, 2, 1, 'okc')], playoff().seedGroups, new Set(['SF-EAST-2'])),
      playInLinks: [{ slotId: 'PI', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'SF-EAST-1' } }],
    } satisfies SeasonSlotBracketSeats;
    expect(offered(data)).toEqual([['SF-EAST-1', []], ['SF-EAST-2', ['bos', 'nyk', 'den']], ['SF-WEST-1', ['okc', 'den']]]);
    // Every choice offered is one the write takes: on the seat whose group the Season sets, sent with a group that holds the team.
    const conferenceOf = new Map(data.teams.map((team) => [team.participantId, team.conferenceId]));
    const groupHolding = (participantId: string) => data.seedGroups.find((group) => group.conferenceId === conferenceOf.get(participantId))?.id ?? null;
    for (const [seatId, teams] of offered(data)) {
      for (const participantId of teams) {
        const seedGroupId = data.seasonGroupSeatIds.has(seatId) ? groupHolding(participantId) : null;
        expect(seasonSeatChangeProblem(data, [{ seatId, participantId, seedGroupId }])).toBeNull();
      }
    }
  });

  describe('the bracket the Season\'s seats draw (#3407)', () => {
    const seated = [seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2), seat('SF', 'WEST', 1, 2, 1, 'okc'), seat('SF', 'WEST', 2, 2, 2)];
    const drawn = (seats: BracketSeat[], over: Partial<SeasonSlotBracketSeats> = {}): SeasonSlotBracketSeats => ({ ...season(seats), competitionSlots: [competitionSlot('SF', SlotKind.SEMIFINAL), competitionSlot('F', SlotKind.FINAL)], ...over });

    it('says which seats meet in each round, each game named by its one conference and the last one the final, and its teams by reference', () => {
      const { games, unreadableSlot } = seasonBracketOf(drawn(seated), true);

      expect(unreadableSlot).toBeNull();
      expect(games.map(({ slot, roundNumber, matchNumber, isFinal, seedGroup, sides }) => [slot.slotId, roundNumber, matchNumber, isFinal, seedGroup?.name ?? null, sides.map(({ seatId, seed, team }) => [seatId, seed, team?.name ?? null])])).toEqual([
        ['SF', 1, 1, false, 'Eastern Conference', [['SF-EAST-1', 1, 'Boston'], ['SF-EAST-2', 2, null]]],
        ['SF', 1, 2, false, 'Western Conference', [['SF-WEST-1', 1, 'Oklahoma City'], ['SF-WEST-2', 2, null]]],
        ['F', 2, 1, true, null, [[null, null, null], [null, null, null]]],
      ]);
    });

    it('offers a side\'s seat to be chosen exactly where the seat\'s write takes a change: not a seat of another slot, nor one a play-in fills', () => {
      const data = drawn([...seated, seat('PI', 'EAST', 7, 1, 1, 'nyk'), seat('PI', 'EAST', 8, 1, 2, 'den')], {
        // A team of each conference that holds no seat, for a write to seat.
        teams: [...season().teams, { participantId: 'mia', name: 'Miami', conferenceId: 'conf-east', feedId: null }, { participantId: 'lal', name: 'Los Angeles', conferenceId: 'conf-west', feedId: null }],
        competitionSlots: [competitionSlot('PI', SlotKind.PLAY_IN), competitionSlot('SF', SlotKind.SEMIFINAL), competitionSlot('F', SlotKind.FINAL)],
        playInLinks: [{ slotId: 'PI', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'SF-EAST-2' } }],
      });
      const sides = seasonBracketOf(data, true).games.flatMap((game) => game.sides).filter((side) => side.seatId !== null);

      expect(sides.filter((side) => side.choosableSeatId !== null).map((side) => side.seatId)).toEqual(['SF-EAST-1', 'SF-WEST-1', 'SF-WEST-2']);
      const writeTakes = (seatId: string | null) => seasonSeatChangeProblem(data, [{ seatId: seatId ?? '', participantId: seatId?.includes('EAST') === true ? 'mia' : 'lal', seedGroupId: null }]) === null;
      expect(sides.map(({ seatId }) => [seatId, writeTakes(seatId)])).toEqual(sides.map(({ seatId, choosableSeatId }) => [seatId, choosableSeatId !== null]));
      // The teams who play for the seat the play-in fills are named on it.
      expect(sides.find((side) => side.seatId === 'SF-EAST-2')).toMatchObject({ team: null, playInTeams: [{ name: 'New York' }, { name: 'Denver' }] });
    });

    it('offers no seat to be chosen where the slot\'s seats cannot be set', () => {
      expect(seasonBracketOf(drawn(seated), false).games.flatMap((game) => game.sides.map((side) => side.choosableSeatId))).toEqual([null, null, null, null, null, null]);
    });

    it('names the slot whose seats make no bracket, and draws nothing wrong of a competition that has no seats yet', () => {
      expect(seasonBracketOf(drawn([seat('SF', 'EAST', 1, 1, 1)]), true).unreadableSlot).toMatchObject({ slotId: 'SF' });
      expect(seasonBracketOf(drawn([]), true)).toEqual({ games: [], unreadableSlot: null });
    });
  });
});

describe('a seat whose group the Season sets: its choices per group (#3363)', () => {
  const season = (seats: BracketSeat[]): SeasonSlotBracketSeats => ({
    seasonSlotId: 'SF', sportLeagueId: 'league', slotKind: SlotKind.SEMIFINAL, competitionSlots: [competitionSlot('SF', SlotKind.SEMIFINAL)], playInLinks: [], event: null,
    sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seats, seedGroups: playoff().seedGroups.map(seasonGroupOf),
    teams: [
      { participantId: 'bos', name: 'Boston', conferenceId: 'conf-east', feedId: null }, { participantId: 'nyk', name: 'New York', conferenceId: 'conf-east', feedId: null },
      { participantId: 'okc', name: 'Oklahoma City', conferenceId: 'conf-west', feedId: null }, { participantId: 'den', name: 'Denver', conferenceId: 'conf-west', feedId: null },
    ],
    providerSeeds: ProviderPlayoffSeeds.NOT_SENT, providerSeasonId: null, seasonGroupSeatIds: new Set(['THIRD']),
    provider: null, providerGroupValues: new Map(), providerGroupValuesOfOtherCompetitions: new Set(),
  });
  /** The seat whose group the Season sets: seed 2, no group until set. */
  const third = (participantId: string | null = null, seedGroupId: string | null = null): BracketSeat => ({ ...seat('SF', 'EAST', 2, 1, 2, participantId), seatId: 'THIRD', seedGroupId });
  const byGroup = (data: SeasonSlotBracketSeats) => seatChoicesOf(data).get('THIRD')?.groupChoices.map(({ seedGroupId, choices }) => [seedGroupId, choices.map((team) => team.participantId)]);

  it('offers each group\'s free teams, every one of which saves with that group, where the team list alone offers teams the group refuses', () => {
    const data = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), third(), seat('SF', 'WEST', 1, 2, 1, 'okc')]);

    expect(byGroup(data)).toEqual([['EAST', ['nyk']], ['WEST', ['den']]]);
    for (const { seedGroupId, choices } of seatChoicesOf(data).get('THIRD')?.groupChoices ?? []) {
      for (const { participantId } of choices) expect(seasonSeatChangeProblem(data, [{ seatId: 'THIRD', participantId, seedGroupId }])).toBeNull();
    }
    // The seat's one list offers both free teams with either group, which the save refuses: why the groups' lists exist.
    expect(seatChoicesOf(data).get('THIRD')?.choices.map((team) => team.participantId)).toEqual(['nyk', 'den']);
    expect(seasonSeatChangeProblem(data, [{ seatId: 'THIRD', participantId: 'den', seedGroupId: 'EAST' }])?.code).toBe('BRACKET_SEAT_TEAM_NOT_IN_GROUP');
  });

  it('keeps the team the seat holds in its own group\'s list, and offers nothing in a group whose seed another seat already holds', () => {
    const data = season([seat('SF', 'EAST', 1, 1, 1, 'bos'), third('nyk', 'EAST'), seat('SF', 'WEST', 2, 2, 2)]);

    expect(byGroup(data)).toEqual([['EAST', ['nyk']], ['WEST', []]]);
    expect(seasonSeatChangeProblem(data, [{ seatId: 'THIRD', participantId: 'okc', seedGroupId: 'WEST' }])?.code).toBe('BRACKET_SEAT_GROUP_SEED_TAKEN');
  });

  it('answers no groups\' lists on a seat whose group is its definition\'s', () => {
    expect(seatChoicesOf(season([seat('SF', 'EAST', 1, 1, 1), third()])).get('SF-EAST-1')?.groupChoices).toEqual([]);
  });
});

describe('a provider\'s seeds loaded into a Season slot\'s seats (10h.2c.4)', () => {
  const teams = [
    { participantId: 'bos', name: 'Boston', conferenceId: 'conf-east', feedId: 'f-bos' }, { participantId: 'nyk', name: 'New York', conferenceId: 'conf-east', feedId: 'f-nyk' },
    { participantId: 'okc', name: 'Oklahoma City', conferenceId: 'conf-west', feedId: 'f-okc' }, { participantId: 'den', name: 'Denver', conferenceId: 'conf-west', feedId: 'f-den' },
  ];
  const slot = (seats: BracketSeat[] = playoff().seats, seedGroups = playoff().seedGroups, seasonGroupSeatIds: ReadonlySet<string> = new Set()): SeasonSlotBracketSeats => ({
    seasonSlotId: 'SF', sportLeagueId: 'league', slotKind: SlotKind.SEMIFINAL, competitionSlots: [competitionSlot('SF', SlotKind.SEMIFINAL)], playInLinks: [], event: null, sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition', seats, seedGroups: seedGroups.map(seasonGroupOf), teams, providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2025',
    seasonGroupSeatIds, provider: { id: 'provider', code: ProviderCode.BALLDONTLIE }, providerGroupValues: new Map(), providerGroupValuesOfOtherCompetitions: new Set(),
  });

  it('puts each seeded team into the slot\'s seat of its seed in its own conference\'s group', () => {
    const seeds = [{ externalId: 'f-bos', seed: 1, seedGroupId: null }, { externalId: 'f-nyk', seed: 2, seedGroupId: null }, { externalId: 'f-okc', seed: 1, seedGroupId: null }, { externalId: 'f-den', seed: 2, seedGroupId: null }];
    expect(providerSeedChanges(slot(), seeds)).toEqual([
      { seatId: 'SF-EAST-1', participantId: 'bos', seedGroupId: null }, { seatId: 'SF-EAST-2', participantId: 'nyk', seedGroupId: null },
      { seatId: 'SF-WEST-1', participantId: 'okc', seedGroupId: null }, { seatId: 'SF-WEST-2', participantId: 'den', seedGroupId: null },
    ]);
  });

  it('leaves alone a seat the provider seeds nowhere, and changes nothing for a seat that already holds its seeded team', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1), seat('SF', 'WEST', 2, 2, 2)]);
    expect(providerSeedChanges(data, [{ externalId: 'f-bos', seed: 1, seedGroupId: null }, { externalId: 'f-okc', seed: 1, seedGroupId: null }])).toEqual([{ seatId: 'SF-WEST-1', participantId: 'okc', seedGroupId: null }]);
  });

  it('moves a team the provider seeds into another seat, emptying the seat it held, and takes a swap of two seats', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1, 'bos'), seat('SF', 'EAST', 2, 1, 2, 'nyk'), seat('SF', 'WEST', 1, 2, 1, 'okc'), seat('SF', 'WEST', 2, 2, 2)]);
    expect(providerSeedChanges(data, [{ externalId: 'f-okc', seed: 2, seedGroupId: null }])).toEqual([{ seatId: 'SF-WEST-2', participantId: 'okc', seedGroupId: null }, { seatId: 'SF-WEST-1', participantId: null, seedGroupId: null }]);
    expect(providerSeedChanges(data, [{ externalId: 'f-bos', seed: 2, seedGroupId: null }, { externalId: 'f-nyk', seed: 1, seedGroupId: null }])).toEqual([
      { seatId: 'SF-EAST-2', participantId: 'bos', seedGroupId: null }, { seatId: 'SF-EAST-1', participantId: 'nyk', seedGroupId: null },
    ]);
  });

  it('leaves out a seed for a team that is not one of the Season\'s, a seed no seat of the slot has, and a team seeded outside its conference\'s group', () => {
    const data = slot([seat('SF', 'EAST', 1, 1, 1), seat('SF', 'EAST', 2, 1, 2)], [playoff().seedGroups[0]]);
    expect(providerSeedChanges(data, [{ externalId: 'f-mia', seed: 1, seedGroupId: null }, { externalId: 'f-bos', seed: 7, seedGroupId: null }, { externalId: 'f-okc', seed: 2, seedGroupId: null }])).toEqual([]);
  });

  it('leaves out a league-wide seat that two seeds name, and a team that holds a seat of another slot', () => {
    const league = [{ id: 'ALL', name: 'League', conferenceId: null }];
    expect(providerSeedChanges(slot([seat('SF', 'ALL', 1, 1, 1), seat('SF', 'ALL', 2, 1, 2)], league), [{ externalId: 'f-bos', seed: 1, seedGroupId: null }, { externalId: 'f-okc', seed: 1, seedGroupId: null }, { externalId: 'f-nyk', seed: 2, seedGroupId: null }]))
      .toEqual([{ seatId: 'SF-ALL-2', participantId: 'nyk', seedGroupId: null }]);
    expect(providerSeedChanges(slot([seat('SF', 'ALL', 2, 1, 2), seat('F', 'ALL', 1, 1, 1, 'bos')], league), [{ externalId: 'f-bos', seed: 2, seedGroupId: null }])).toEqual([]);
  });
});

describe('a seat whose group the Season sets (10h.3a)', () => {
  /**
   * A World Cup-shaped slot: group A's winner holds (A, 1) and group B's runner-up (B, 2), each on a
   * seat whose group is the definition's; two thirds' seats hold seed 3 with the group the Season sets.
   */
  const groups = [{ id: 'A', name: 'Group A', conferenceId: null }, { id: 'B', name: 'Group B', conferenceId: null }];
  const third = (seatId: string, matchNumber: number, seedGroupId: string | null = null, participantId: string | null = null): BracketSeat => ({ seatId, slotId: 'R32', seedGroupId, seed: 3, matchNumber, startingSideNumber: 2, participantId, teamSetAt: null });
  const teams = ['mex', 'can', 'usa', 'bra'].map((participantId) => ({ participantId, name: participantId, conferenceId: null, feedId: `f-${participantId}` }));
  const data = (thirds: BracketSeat[] = [third('T1', 1), third('T2', 2)], providerGroupValues = new Map<string, string>()): SeasonSlotBracketSeats => ({
    seasonSlotId: 'R32', sportLeagueId: 'league', slotKind: SlotKind.ROUND_OF_32, competitionSlots: [competitionSlot('R32', SlotKind.ROUND_OF_32)], playInLinks: [], event: null,
    sportLeagueSeasonCompetitionId: 'season-competition', sportLeagueCompetitionId: 'competition',
    seats: [{ ...seat('R32', 'A', 1, 1, 1), slotId: 'R32' }, { ...seat('R32', 'B', 2, 2, 1), slotId: 'R32' }, ...thirds],
    seasonGroupSeatIds: new Set(['T1', 'T2']),
    seedGroups: groups.map(seasonGroupOf), teams, providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2026', provider: { id: 'provider', code: ProviderCode.BALLDONTLIE }, providerGroupValues, providerGroupValuesOfOtherCompetitions: new Set(),
  });

  it('takes a third\'s team with its group, a correction of that group, and both cleared together', () => {
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'T1', participantId: 'usa', seedGroupId: 'A' }, { seatId: 'T2', participantId: 'bra', seedGroupId: 'B' }])).toBeNull();
    const seated = data([third('T1', 1, 'A', 'usa'), third('T2', 2)]);
    expect(seasonSeatChangeProblem(seated, [{ seatId: 'T1', participantId: 'usa', seedGroupId: 'B' }])).toBeNull();
    expect(seasonSeatChangeProblem(seated, [{ seatId: 'T1', participantId: null, seedGroupId: null }])).toBeNull();
  });

  it('refuses a team without its group, or a group without a team, as BRACKET_SEAT_GROUP_REQUIRED', () => {
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'T1', participantId: 'usa', seedGroupId: null }])?.code).toBe('BRACKET_SEAT_GROUP_REQUIRED');
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'T1', participantId: null, seedGroupId: 'A' }])?.code).toBe('BRACKET_SEAT_GROUP_REQUIRED');
  });

  it('refuses a group of another competition as BRACKET_SEED_GROUP_UNKNOWN, and a group on a seat whose group is the definition\'s as BRACKET_SEAT_GROUP_FIXED', () => {
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'T1', participantId: 'usa', seedGroupId: 'Z' }])?.code).toBe('BRACKET_SEED_GROUP_UNKNOWN');
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'R32-A-1', participantId: 'mex', seedGroupId: 'A' }])?.code).toBe('BRACKET_SEAT_GROUP_FIXED');
  });

  it('refuses two thirds of one group as BRACKET_SEAT_GROUP_SEED_TAKEN, which the database\'s unique cannot see, and takes a swap of their groups in one change', () => {
    expect(seasonSeatChangeProblem(data(), [{ seatId: 'T1', participantId: 'usa', seedGroupId: 'A' }, { seatId: 'T2', participantId: 'bra', seedGroupId: 'A' }])?.code).toBe('BRACKET_SEAT_GROUP_SEED_TAKEN');
    const seated = data([third('T1', 1, 'A', 'usa'), third('T2', 2, 'B', 'bra')]);
    expect(seasonSeatChangeProblem(seated, [{ seatId: 'T2', participantId: 'can', seedGroupId: 'A' }])?.code).toBe('BRACKET_SEAT_GROUP_SEED_TAKEN');
    expect(seasonSeatChangeProblem(seated, [{ seatId: 'T1', participantId: 'usa', seedGroupId: 'B' }, { seatId: 'T2', participantId: 'bra', seedGroupId: 'A' }])).toBeNull();
  });

  it('refuses a group winner seated again as a third, as BRACKET_SEAT_TEAM_TAKEN', () => {
    const seated = data();
    seated.seats[0] = { ...seated.seats[0], participantId: 'mex' };
    expect(seasonSeatChangeProblem(seated, [{ seatId: 'T1', participantId: 'mex', seedGroupId: 'B' }])?.code).toBe('BRACKET_SEAT_TEAM_TAKEN');
  });

  it('seats a seed the feed sends in a group only on that group\'s seat of its seed, never on a third\'s seat, and a seed in no group by the conference rule', () => {
    expect(providerSeedChanges(data(), [
      { externalId: 'f-mex', seed: 1, seedGroupId: 'A' }, { externalId: 'f-can', seed: 2, seedGroupId: 'B' },
      { externalId: 'f-usa', seed: 1, seedGroupId: 'B' }, { externalId: 'f-bra', seed: 3, seedGroupId: 'A' },
    ])).toEqual([{ seatId: 'R32-A-1', participantId: 'mex', seedGroupId: null }, { seatId: 'R32-B-2', participantId: 'can', seedGroupId: null }]);
  });

  it('applies a change\'s group only to a seat whose group the Season sets', () => {
    const seats = data().seats;
    expect(withSeatGroups(seats, new Set(['T1']), [{ seatId: 'T1', seedGroupId: 'A' }, { seatId: 'R32-A-1', seedGroupId: 'B' }]).map((each) => each.seedGroupId)).toEqual(['A', 'B', 'A', null]);
  });
});

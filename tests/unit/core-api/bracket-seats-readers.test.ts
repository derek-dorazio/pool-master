import type { SeasonSlotSeatRows, SlotBracketSeats } from '@poolmaster/shared/db';
import { type BracketSeat, CompetitionFieldSource, PlayInLinkTargetKind, PlayInOutcome, ProviderCode, ProviderPlayoffSeeds, SlotKind, SlotPairing } from '@poolmaster/shared/domain';
import { EventBracketSeatsReader } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import { SeasonSlotSeatsReader, type SeasonSlotSeatsReaderDeps } from '../../../packages/core-api/src/modules/events/season-slot-seats-reader';

// The two joins of a bracket's seats (#3994): the events owner's rounds and matches with the sport
// catalog's seats, and the teams' names, feed ids and seeds their owners hold. What each owner
// answers is given here; the queries behind them are proved against Postgres.

const seat = (slotId: string, seed: number): BracketSeat => ({
  seatId: `${slotId}-${String(seed)}`, slotId, seedGroupId: 'group-1', seed, matchNumber: 1, startingSideNumber: seed, participantId: null, teamSetAt: null,
});
const slot = (seasonSlotId: string, competition: string, over: Partial<SlotBracketSeats> = {}): SlotBracketSeats => ({
  seasonSlotId, sportLeagueCompetitionId: competition, slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED, fieldSource: CompetitionFieldSource.FEED, seats: [seat(seasonSlotId, 1), seat(seasonSlotId, 2)], ...over,
});

describe('EventBracketSeatsReader', () => {
  const link = { slotId: 'a-1', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'a-2-1' } } as const;
  const group = (id: string, sportLeagueCompetitionId: string) => ({ id, name: id, conferenceId: null, sportLeagueCompetitionId });

  function reader(rounds: ReadonlyArray<readonly [event: string, round: number, slot: string]>, slots: readonly SlotBracketSeats[]) {
    const asked: string[][] = [];
    const held = (ids: readonly string[]) => {
      asked.push([...ids]);
      return slots.filter((each) => ids.includes(each.seasonSlotId));
    };
    return {
      asked,
      reads: new EventBracketSeatsReader({
        slotPlays: { findRounds: async (events) => rounds.filter(([event]) => events.includes(event)).map(([sportEventId, roundNumber, seasonSlotId]) => ({ sportEventId, roundNumber, seasonSlotId })) },
        bracketSeats: {
          findSlotSeats: async (ids) => held(ids),
          findSlotBrackets: async (ids) => ({ slots: held(ids), seedGroups: [group('group-a', 'comp-a'), group('group-b', 'comp-b')], playInLinks: [link] }),
        },
      }),
    };
  }

  it('gives each event only its own rounds, seats, seed groups and play-in links, and leaves out one none of whose slots has a seat', async () => {
    const { reads } = reader(
      [['event-a', 1, 'a-1'], ['event-a', 2, 'a-2'], ['event-b', 1, 'b-1'], ['seatless', 1, 'c-1']],
      [slot('a-1', 'comp-a', { slotKind: SlotKind.PLAY_IN }), slot('a-2', 'comp-a', { seats: [] }), slot('b-1', 'comp-b', { fieldSource: CompetitionFieldSource.SEATS }), slot('c-1', 'comp-c', { seats: [] })],
    );

    const found = await reads.findForEvents(['event-a', 'event-b', 'seatless']);

    expect([...found.keys()]).toEqual(['event-a', 'event-b']);
    expect(found.get('event-a')).toEqual({
      rounds: [
        { roundNumber: 1, seasonSlotId: 'a-1', slotKind: SlotKind.PLAY_IN, pairing: SlotPairing.FIXED },
        { roundNumber: 2, seasonSlotId: 'a-2', slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED },
      ],
      seats: [seat('a-1', 1), seat('a-1', 2)],
      seedGroups: [{ id: 'group-a', name: 'group-a', conferenceId: null }],
      fieldSource: CompetitionFieldSource.FEED,
      playInLinks: [link],
    });
    expect(found.get('event-b')).toMatchObject({ fieldSource: CompetitionFieldSource.SEATS, seedGroups: [{ id: 'group-b' }], playInLinks: [] });
    await expect(reads.findForEvent('seatless')).resolves.toBeNull();
  });

  it('gives a slot played over several rounds its seats once, and each round of it', async () => {
    const { reads } = reader([['event-a', 1, 'a-1'], ['event-a', 2, 'a-1']], [slot('a-1', 'comp-a')]);

    const found = await reads.findSeatsForEvent('event-a');

    expect(found?.rounds.map((round) => [round.roundNumber, round.seasonSlotId])).toEqual([[1, 'a-1'], [2, 'a-1']]);
    expect(found?.seats).toEqual([seat('a-1', 1), seat('a-1', 2)]);
  });

  it('answers null for the seats of an event with rounds and no seat', async () => {
    const { reads } = reader([['event-a', 1, 'a-1']], [slot('a-1', 'comp-a', { seats: [] })]);

    await expect(reads.findSeatsForEvent('event-a')).resolves.toBeNull();
  });
});

describe('SeasonSlotSeatsReader', () => {
  const rows: SeasonSlotSeatRows = {
    sportLeagueId: 'league', slotKind: SlotKind.SEMIFINAL, slotKinds: new Map([['slot-1', SlotKind.SEMIFINAL]]), sportLeagueSeasonCompetitionId: 'season-comp', sportLeagueCompetitionId: 'comp',
    seats: [seat('slot-1', 1)], seasonGroupSeatIds: new Set(), playInLinks: [], seedGroups: [],
    teams: [{ participantId: 'team-b', conferenceId: 'east' }, { participantId: 'team-a', conferenceId: null }],
    eventsMapping: { sportLeagueProviderMappingId: 'mapping', providerLeagueId: 'provider-league', providerSeasonId: '2026' },
  };
  const provider = { id: 'provider-1', code: ProviderCode.BALLDONTLIE };

  function reader(slotRows: SeasonSlotSeatRows | null) {
    const scopedTo: Array<string | null> = [];
    const providerReads: string[] = [];
    const deps: SeasonSlotSeatsReaderDeps = {
      bracketSeats: {
        findForSeasonSlot: async (_slotId, sportEventId) => {
          scopedTo.push(sportEventId);
          return slotRows;
        },
        findSeatedPairs: async () => [{ seasonSlotId: 'slot-1', participantIds: ['team-a', 'team-b'] }],
      },
      slotPlays: {
        findEventOnSlot: async () => ({ id: 'event-1', isDraft: true }),
        findPairedMatches: async () => [{ seasonSlotId: 'slot-2', participantIds: ['team-b', 'unmapped'] }, { seasonSlotId: 'slot-2', participantIds: ['team-b', 'team-a'] }],
      },
      participants: { findNamesInOrder: async (ids) => ['team-a', 'team-b'].filter((id) => ids.includes(id)).map((id) => ({ id, name: id.toUpperCase() })) },
      participantMappings: {
        findTeamFeedIds: async (ids, mappingId) => {
          providerReads.push(mappingId);
          return new Map(ids.filter((id) => id !== 'unmapped').map((id) => [id, `feed-${id}`]));
        },
      },
      providerSettings: {
        findPlayoffSeedSource: async (providerLeagueId) => {
          providerReads.push(providerLeagueId);
          return { playoffSeeds: ProviderPlayoffSeeds.SENT, provider };
        },
      },
      definitionMappings: {
        findSeedGroupValues: async () => [
          { sportLeagueCompetitionId: 'comp', seedGroupId: 'group-1', providerValue: 'A' },
          { sportLeagueCompetitionId: 'other', seedGroupId: 'group-9', providerValue: 'Z' },
        ],
      },
    };
    return { reads: new SeasonSlotSeatsReader(deps), scopedTo, providerReads };
  }

  it('joins the Season\'s teams, in name order, to their feed ids, the event on the slot and what the league\'s provider sends, naming another competition\'s group values apart', async () => {
    const { reads, scopedTo } = reader(rows);

    const found = await reads.findForSeasonSlot('slot-1');

    expect(scopedTo).toEqual(['event-1']);
    expect(found).toMatchObject({
      seasonSlotId: 'slot-1', event: { id: 'event-1', isDraft: true }, providerSeeds: ProviderPlayoffSeeds.SENT, providerSeasonId: '2026', provider,
      teams: [{ participantId: 'team-a', name: 'TEAM-A', conferenceId: null, feedId: 'feed-team-a' }, { participantId: 'team-b', name: 'TEAM-B', conferenceId: 'east', feedId: 'feed-team-b' }],
    });
    expect(found?.providerGroupValues).toEqual(new Map([['A', 'group-1']]));
    expect(found?.providerGroupValuesOfOtherCompetitions).toEqual(new Set(['Z']));
  });

  it('asks nothing of the provider for a league that syncs from none, which sends no seeds and names no team', async () => {
    const { reads, providerReads } = reader({ ...rows, eventsMapping: null });

    const found = await reads.findForSeasonSlot('slot-1');

    expect(providerReads).toEqual([]);
    expect(found).toMatchObject({ providerSeeds: ProviderPlayoffSeeds.NOT_SENT, providerSeasonId: null, provider: null });
    expect(found?.teams.map((team) => team.feedId)).toEqual([null, null]);
  });

  it('answers null for a slot that does not exist', async () => {
    await expect(reader(null).reads.findForSeasonSlot('gone')).resolves.toBeNull();
  });

  it('names the two teams of each seated pair and stored match by feed id, leaving out a match with a team the provider has no id for', async () => {
    await expect(reader(rows).reads.findMatchHolders('season', ['slot-1', 'slot-2'], 'mapping')).resolves.toEqual([
      { seasonSlotId: 'slot-1', teamFeedIds: ['feed-team-a', 'feed-team-b'] },
      { seasonSlotId: 'slot-2', teamFeedIds: ['feed-team-b', 'feed-team-a'] },
    ]);
  });
});

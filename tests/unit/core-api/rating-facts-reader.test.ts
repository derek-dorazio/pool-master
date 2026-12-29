import type { CompletedSlotGame, OpenWeekSlot, PlacedSlot } from '@poolmaster/shared/db';
import { ProviderCode, ProviderSyncKind, ProviderSyncStart } from '@poolmaster/shared/domain';
import { RatingFactsReader, type RatingFactsReaderDeps } from '../../../packages/core-api/src/modules/player-ratings/rating-facts-reader';
import { buildProviderMapping } from '../../factories';

// How each owner's answer becomes what the rating job reads (#3994). What each read answers from the
// database is in player-ratings.integration.ts and rating-window-slots.integration.ts.

const NUMBERS = { gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 };

function readerOver(over: { [Owner in keyof RatingFactsReaderDeps]?: Partial<RatingFactsReaderDeps[Owner]> } = {}) {
  const deps: RatingFactsReaderDeps = {
    sportLeagues: {
      findRatingSettings: jest.fn(async () => ({ currentSeasonId: 'season', platformRatingProfileId: 'profile', platformScoringProfileId: 'composite' })),
      findRatedPositions: jest.fn(async () => new Map([['guard', 10], ['center', 6]])),
      findMappingsSyncing: jest.fn(async () => new Map([['league', { id: 'mapping', providerLeagueId: 'at-feed' }]])),
      ...over.sportLeagues,
    },
    leagueSyncs: { findSyncProvidersOf: jest.fn(async () => null), ...over.leagueSyncs },
    seasons: {
      findLatestCompletedSlotId: jest.fn(async () => 'week-2'),
      findRatingWindowSlots: jest.fn(async () => [{ seasonSlotId: 'week-2', startsAt: new Date('2026-12-08T00:00:00Z') }, { seasonSlotId: 'week-1', startsAt: new Date('2026-12-01T00:00:00Z') }]),
      findOpenWeekSlots: jest.fn(async () => []),
      findTeamsOfSeason: jest.fn(async () => new Map([['season-team', 'team']])),
      ...over.seasons,
    },
    profiles: { findNumbers: jest.fn(async () => NUMBERS), ...over.profiles },
    definitionMappings: { findPlacedByCalendarWeek: jest.fn(async () => ['definition']), ...over.definitionMappings },
    ratings: { findStoredRatings: jest.fn(async () => []), ...over.ratings },
    slotPlays: { findCompletedGames: jest.fn(async () => []), findPlacedSlots: jest.fn(async () => new Map()), ...over.slotPlays },
    stats: { findPlayerSides: jest.fn(async () => []), ...over.stats },
    scores: { findScoresUnder: jest.fn(async () => ({ gameIdsScored: new Set<string>(), scoreByGameAndPlayer: new Map() })), ...over.scores },
  };
  return { reader: new RatingFactsReader(deps), deps };
}

describe('RatingFactsReader.findLeague', () => {
  it('gives the league its rating profile\'s numbers, none for a league that names no profile, and null for no such league', async () => {
    const settings = { currentSeasonId: 'season', platformScoringProfileId: 'composite' };
    const unrated = readerOver({ sportLeagues: { findRatingSettings: async () => ({ ...settings, platformRatingProfileId: null }) } });

    await expect(readerOver().reader.findLeague('league')).resolves.toEqual({ sportLeagueId: 'league', ...settings, ratingProfile: NUMBERS });
    await expect(unrated.reader.findLeague('league')).resolves.toEqual({ sportLeagueId: 'league', ...settings, ratingProfile: null });
    expect(unrated.deps.profiles.findNumbers).not.toHaveBeenCalled();
    await expect(readerOver({ sportLeagues: { findRatingSettings: async () => null } }).reader.findLeague('gone')).resolves.toBeNull();
  });
});

describe('RatingFactsReader.findBoxScoreProvider', () => {
  it('names the provider the league\'s box score sync reads, and none for a league whose box scores no provider sends or for no such league', async () => {
    const mapping = buildProviderMapping({ providerCode: ProviderCode.POOLMASTER, providerSyncStart: ProviderSyncStart.ON_LOAD });
    const syncing = (syncKind: ProviderSyncKind) => readerOver({ leagueSyncs: { findSyncProvidersOf: async () => ({ id: 'league', name: 'League', sportId: 'sport', timeZone: 'UTC', currentSeasonId: 'season', isActive: true, syncProviders: [{ syncKind, mapping }] }) } }).reader;

    await expect(syncing(ProviderSyncKind.BOX_SCORES).findBoxScoreProvider('league')).resolves.toEqual({ providerCode: ProviderCode.POOLMASTER, syncStart: ProviderSyncStart.ON_LOAD });
    await expect(syncing(ProviderSyncKind.EVENTS).findBoxScoreProvider('league')).resolves.toBeNull();
    await expect(readerOver().reader.findBoxScoreProvider('gone')).resolves.toBeNull();
  });
});

describe('RatingFactsReader.findRosterRows', () => {
  const stored = { rosterRowId: 'row', participantId: 'player', seasonTeamId: 'season-team', positionId: 'center', rating: 4, ratingAsOfSeasonSlotId: 'week-1' };

  it('gives each rostered player their team and their position\'s baseline, asking only for the positions a field picks', async () => {
    const { reader, deps } = readerOver({ ratings: { findStoredRatings: jest.fn(async () => [stored]) } });

    await expect(reader.findRosterRows('league', 'season')).resolves.toEqual([{ rosterRowId: 'row', participantId: 'player', teamId: 'team', baselineRating: 6, rating: 4, ratingAsOfSeasonSlotId: 'week-1' }]);
    expect(deps.ratings.findStoredRatings).toHaveBeenCalledWith('season', ['guard', 'center']);
  });

  it('fails, naming the team, when a roster row names a Season team that was not read, rather than rating the player on none', async () => {
    const { reader } = readerOver({ ratings: { findStoredRatings: async () => [{ ...stored, seasonTeamId: 'gone' }] } });

    await expect(reader.findRosterRows('league', 'season')).rejects.toThrow('No Season team gone, which a roster row names');
  });
});

describe('RatingFactsReader.findWindowGames', () => {
  it('puts the Games newest first: by their slot, then their Match\'s kickoff with an unknown one last, then a series\' later Game, then by id (#2947)', async () => {
    const game = (sportEventRoundMatchGameId: string, seasonSlotId: string, matchKickoff: string | null, gameNumber = 1): CompletedSlotGame => ({
      sportEventRoundMatchGameId, sportEventId: 'event', seasonSlotId, gameNumber, matchKickoff: matchKickoff === null ? null : new Date(matchKickoff), sides: [{ sportEventRoundMatchSideId: 'side', participantId: 'team' }],
    });
    const sides = [{ sportEventRoundMatchGameId: 'late', participantId: 'player', sportEventRoundMatchSideId: 'side' }];
    const { reader, deps } = readerOver({
      slotPlays: { findCompletedGames: jest.fn(async () => [
        game('older-week', 'week-1', '2026-12-30T00:00:00Z'), game('b-unknown', 'week-2', null), game('a-unknown', 'week-2', null), game('game-1', 'week-2', '2026-12-10T00:00:00Z'),
        game('game-2', 'week-2', '2026-12-10T00:00:00Z', 2), game('late', 'week-2', '2026-12-12T00:00:00Z'),
      ]) },
      stats: { findPlayerSides: jest.fn(async () => sides) },
    });

    const { games, playerSides } = await reader.findWindowGames('league', 'season');

    expect(games.map((each) => each.sportEventRoundMatchGameId)).toEqual(['late', 'game-2', 'game-1', 'a-unknown', 'b-unknown', 'older-week']);
    expect(games[0]).toEqual({ sportEventRoundMatchGameId: 'late', sportEventId: 'event', sides: [{ sportEventRoundMatchSideId: 'side', teamId: 'team' }] });
    expect(playerSides).toEqual(sides);
    expect(deps.slotPlays.findCompletedGames).toHaveBeenCalledWith(['week-2', 'week-1']);
    expect(deps.stats.findPlayerSides).toHaveBeenCalledWith('league', ['week-2', 'week-1']);
  });

  it('tells slots that start together, or that have no start, apart by their Games\' kickoffs, and puts a slot with no start last', async () => {
    const game = (seasonSlotId: string, matchKickoff: string): CompletedSlotGame => ({ sportEventRoundMatchGameId: seasonSlotId, sportEventId: 'event', seasonSlotId, gameNumber: 1, matchKickoff: new Date(matchKickoff), sides: [] });
    const together = new Date('2026-12-08T00:00:00Z');
    const { reader } = readerOver({
      seasons: { findRatingWindowSlots: async () => [{ seasonSlotId: 'a', startsAt: together }, { seasonSlotId: 'b', startsAt: together }, { seasonSlotId: 'c', startsAt: null }, { seasonSlotId: 'd', startsAt: null }] },
      slotPlays: { findCompletedGames: async () => [game('a', '2026-12-09T00:00:00Z'), game('b', '2026-12-10T00:00:00Z'), game('c', '2026-12-11T00:00:00Z'), game('d', '2026-12-12T00:00:00Z')] },
    });

    const { games } = await reader.findWindowGames('league', 'season');

    expect(games.map((each) => each.sportEventRoundMatchGameId)).toEqual(['b', 'a', 'd', 'c']);
  });
});

describe('RatingFactsReader.findUnfilledWeekSlots', () => {
  it('gives each open week the event on it and whether a Game is placed there, and none for a free one, for the definitions the events sync\'s mapping places by week', async () => {
    const week = { weekNumber: 1, startsAt: new Date('2026-10-19T04:00:00.000Z'), endsAt: new Date('2026-10-26T04:00:00.000Z') };
    const slots: OpenWeekSlot[] = ['played', 'free'].map((seasonSlotId) => ({ seasonSlotId, sportLeagueSeasonId: 'season', week }));
    const placed: PlacedSlot = { sportEventId: 'event', hasPlacedGames: true };
    const { reader, deps } = readerOver({ seasons: { findOpenWeekSlots: jest.fn(async () => slots) }, slotPlays: { findPlacedSlots: jest.fn(async () => new Map([['played', placed]])) } });

    await expect(reader.findUnfilledWeekSlots('league', 'season')).resolves.toEqual([
      { ...slots[0], event: { sportEventId: 'event', hasGames: true } },
      { ...slots[1], event: null },
    ]);
    expect(deps.sportLeagues.findMappingsSyncing).toHaveBeenCalledWith(['league'], ProviderSyncKind.EVENTS);
    expect(deps.definitionMappings.findPlacedByCalendarWeek).toHaveBeenCalledWith('mapping');
    expect(deps.seasons.findOpenWeekSlots).toHaveBeenCalledWith('league', 'season', ['definition']);
  });

  it('answers none, reading no slot, for a league no provider syncs', async () => {
    const { reader, deps } = readerOver({ sportLeagues: { findMappingsSyncing: async () => new Map() } });

    await expect(reader.findUnfilledWeekSlots('league', 'season')).resolves.toEqual([]);
    expect(deps.seasons.findOpenWeekSlots).not.toHaveBeenCalled();
  });
});

describe('RatingFactsReader.findAsOfSeasonSlotId and findGameScores', () => {
  it('pass on the latest completed slot, and the scores of the Games under the composite asked for', async () => {
    const { reader, deps } = readerOver();

    await expect(reader.findAsOfSeasonSlotId('league')).resolves.toBe('week-2');
    await reader.findGameScores(['game'], 'composite');
    expect(deps.scores.findScoresUnder).toHaveBeenCalledWith('composite', ['game']);
  });
});

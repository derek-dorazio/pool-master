/**
 * What `SportLeaguePageReader` makes of each owner's rows (#1865, #3994): the syncs an event takes,
 * the codes and values each provider gives a league's definitions, a Season's champions and events, a
 * player's team and position, and an event's page. The queries are the integration suite's
 * (`prisma-sport-league-page-reader.integration.ts`).
 */
import type { PageSeasonRow, PageSeasonSlotRow, SportLeaguePageEventRow, SportLeaguePageLeagueRow, SyncsCardProviderLeague } from '@poolmaster/shared/db';
import {
  LeaguePhase, ParticipantType, ProviderCode, ProviderSeasonType, ProviderSyncKind, ProviderSyncStart, SeasonCompetitionStatus, SeasonSlotStatus, SeriesFormat,
  SlotKind, SlotPairing, SlotProviderMatchType, Sport, SportEventParticipantStatus, SportEventStatus, StartPrecision,
} from '@poolmaster/shared/domain';
import { SportLeaguePageReader, type SportLeaguePageReaderDeps } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page-reader';

const NOW = new Date('2027-01-15T12:00:00.000Z');

function providerLeague(id: string, overrides: Partial<SyncsCardProviderLeague> = {}): SyncsCardProviderLeague {
  const providerCode = overrides.providerCode ?? ProviderCode.BALLDONTLIE;
  return {
    providerLeagueId: id, providerLeagueCode: id, providerLeagueName: id.toUpperCase(), providerCode, providerName: providerCode, providerRowId: `row-${providerCode}`,
    providerIsEnabled: true, providerSyncStart: ProviderSyncStart.SCHEDULED, providerHasPlayerStats: true, providerLeagueListsPlayers: true, providerLeagueStatCorrectionHours: 120,
    syncProvider: { providerId: `row-${providerCode}`, providerLeagueId: id, name: providerCode, startsOnLoad: false, namesOurKeys: false, loadExpectations: [] },
    syncProviderSwitch: { code: providerCode, isEnabled: true, webhooksEnabled: false },
    ...overrides,
  };
}

const LEAGUES = new Map([
  ['nfl', providerLeague('nfl')],
  ['docs', providerLeague('docs', { providerCode: ProviderCode.POOLMASTER, syncProvider: { providerId: 'row-docs', providerLeagueId: 'docs', name: 'Documents', startsOnLoad: true, namesOurKeys: true, loadExpectations: [] } })],
]);

const LEAGUE: SportLeaguePageLeagueRow = {
  id: 'league', sport: Sport.FOOTBALL, isActive: true, timeZone: 'America/New_York', autoReleaseDaysBeforeStart: 7, platformTierProfileId: 'tiers',
  syncs: [
    { syncKind: ProviderSyncKind.EVENTS, mapping: { id: 'm-nfl', providerLeagueId: 'nfl' } },
    { syncKind: ProviderSyncKind.SCORES, mapping: { id: 'm-docs', providerLeagueId: 'docs' } },
    { syncKind: ProviderSyncKind.ROSTER, mapping: { id: 'm-nfl', providerLeagueId: 'nfl' } },
  ],
};

function readerOf(given: { [Dep in keyof SportLeaguePageReaderDeps]?: Partial<SportLeaguePageReaderDeps[Dep]> } = {}): SportLeaguePageReader {
  const none = () => jest.fn().mockResolvedValue([]);
  const nothing = () => jest.fn().mockResolvedValue(new Map());
  return new SportLeaguePageReader({
    sportLeagues: { findPageLeague: jest.fn().mockResolvedValue(LEAGUE), findCurrentSeason: jest.fn().mockResolvedValue({ name: 'NFL', currentSeasonId: 'season' }), ...given.sportLeagues },
    structure: {
      findStructure: none(), findSeasons: jest.fn().mockResolvedValue(null), findPositions: none(), findConferences: none(),
      findMappings: jest.fn().mockResolvedValue([{ id: 'm-nfl', providerLeagueId: 'nfl' }, { id: 'm-docs', providerLeagueId: 'docs' }]), ...given.structure,
    },
    seasons: { findSlotStartFacts: none(), findSlotNames: nothing(), findTeamsOfSeason: nothing(), ...given.seasons },
    events: { findEventsOfLeague: none(), findEvent: jest.fn().mockResolvedValue(null), findEventSeason: jest.fn().mockResolvedValue(null), findSlotEvents: none(), findPlayerRows: none(), findPlayerTierNumbers: nothing(), ...given.events },
    field: { findBySportEvent: none(), ...given.field },
    sportEvents: { countParticipants: nothing(), ...given.sportEvents },
    slotPlays: { findEventIdsOnSlots: nothing(), ...given.slotPlays },
    participants: { findForLeaguePage: none(), findNamesInOrder: none(), ...given.participants },
    participantMappings: { findShownIdsOfLeague: nothing(), findShownIds: nothing(), ...given.participantMappings },
    rosters: { findRowsOfSeason: none(), findPositionIds: nothing(), ...given.rosters },
    providers: { findSyncsCardLeagues: jest.fn().mockResolvedValue(LEAGUES), findMappedLeagues: jest.fn().mockResolvedValue(LEAGUES), ...given.providers },
    definitionMappings: {
      findSlotValuesOfLeague: none(), findPositionCodesOfLeague: none(), findConferenceCodesOfLeague: jest.fn().mockResolvedValue({ conferences: [], divisions: [] }),
      findLeaguesNamingPositions: jest.fn().mockResolvedValue(new Set()), findEventsPlacements: nothing(), ...given.definitionMappings,
    },
    syncRuns: { findLatestOfLeague: none(), findLatestOfEvents: nothing(), ...given.syncRuns },
    tierProfiles: { findSources: jest.fn().mockResolvedValue(['ODDS', 'SEED']), ...given.tierProfiles },
    templates: { hasSetupPickingPlayers: jest.fn().mockResolvedValue(false), ...given.templates },
    eventPages: { findActiveOfEvents: none(), ...given.eventPages },
    years: { findFrozen: jest.fn().mockResolvedValue({ seasonSlotIds: new Set(), sportLeagueSeasonIds: new Set() }), ...given.years },
  });
}

const eventRow = (id: string, overrides: Partial<SportLeaguePageEventRow> = {}): SportLeaguePageEventRow => ({
  id, name: 'Opener', weekName: null, sportLeagueId: 'league', sportLeagueSeasonId: 'season', startDate: NOW, endDate: null, status: SportEventStatus.SCHEDULED,
  releasedAt: null, lastReleaseCheck: null, seasonSlotIds: [], namedAtOurKeys: false, ...overrides,
});
const slotFacts = (seasonSlotId: string, isTestData: boolean) => ({
  seasonSlotId, sportLeagueId: 'league', sportLeagueSeasonId: 'season', isTestData, status: SeasonSlotStatus.SCHEDULED, start: isTestData ? null : { at: NOW, precision: StartPrecision.DATE_TIME }, end: null,
});

describe('SportLeaguePageReader', () => {
  it('answers null from every read of a league, and of an event, that does not exist', async () => {
    const missing = jest.fn().mockResolvedValue(null);
    const reader = readerOf({ sportLeagues: { findPageLeague: missing, findCurrentSeason: missing }, structure: { findStructure: missing, findSeasons: missing, findPositions: missing, findConferences: missing } });

    await expect(Promise.all([
      reader.readSyncFacts('x'), reader.readEventFacts('x'), reader.readStructure('x'), reader.readSeasons('x'), reader.readParticipants('x'),
      reader.readPositions('x'), reader.readConferences('x'), reader.readEventPlayerField('x'), reader.readEventPageFacts('x'),
    ])).resolves.toEqual(Array.from({ length: 9 }, () => null));
    await expect(readerOf({ sportLeagues: { findPageLeague: missing }, events: { findEvent: jest.fn().mockResolvedValue(eventRow('e')) } }).readEventPageFacts('e')).resolves.toBeNull();
  });
});

describe('SportLeaguePageReader.readSyncFacts', () => {
  it('gives each synced kind its provider league, and asks the roster sync\'s own mapping whether it names positions', async () => {
    const findLeaguesNamingPositions = jest.fn().mockResolvedValue(new Set(['league']));

    const facts = await readerOf({ definitionMappings: { findLeaguesNamingPositions }, templates: { hasSetupPickingPlayers: jest.fn().mockResolvedValue(true) } }).readSyncFacts('league');

    expect(findLeaguesNamingPositions).toHaveBeenCalledWith(['m-nfl']);
    expect(facts).toMatchObject({ syncsRoster: true, readsBoxScores: true, latestRuns: [], league: { id: 'league', sport: Sport.FOOTBALL } });
    expect(facts?.league.syncProviders.map(({ syncKind, mapping }) => [syncKind, mapping.id, mapping.syncProvider.providerLeagueId])).toEqual([
      [ProviderSyncKind.EVENTS, 'm-nfl', 'nfl'], [ProviderSyncKind.SCORES, 'm-docs', 'docs'], [ProviderSyncKind.ROSTER, 'm-nfl', 'nfl'],
    ]);
  });
});

describe('SportLeaguePageReader.readEventFacts', () => {
  it('gives a real event every sync of its league, a loaded test event only those from documents and one made by hand none, and leaves out a field with no rows', async () => {
    const reader = readerOf({
      events: { findEventsOfLeague: jest.fn().mockResolvedValue([eventRow('real', { seasonSlotIds: ['s-real'] }), eventRow('loaded', { seasonSlotIds: ['s-test'], namedAtOurKeys: true }), eventRow('by-hand', { seasonSlotIds: ['s-test'] })]) },
      seasons: { findSlotStartFacts: jest.fn().mockResolvedValue([slotFacts('s-real', false), slotFacts('s-test', true)]) },
      sportEvents: { countParticipants: jest.fn().mockResolvedValue(new Map([['real', 26], ['loaded', 0]])) },
    });

    const facts = await reader.readEventFacts('league');

    expect(facts?.events.map((event) => [event.id, event.isTestData, event.kindSyncProviders.map(({ syncKind }) => syncKind)])).toEqual([
      ['real', false, expect.arrayContaining([ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES, ProviderSyncKind.ROSTER])],
      ['loaded', true, [ProviderSyncKind.SCORES]],
      ['by-hand', true, []],
    ]);
    expect(facts?.events[0]?.slots).toEqual([{ status: SeasonSlotStatus.SCHEDULED, isTestData: false, startsAt: NOW, startsAtPrecision: StartPrecision.DATE_TIME }]);
    expect(facts?.events[1]?.slots).toEqual([{ status: SeasonSlotStatus.SCHEDULED, isTestData: true, startsAt: null, startsAtPrecision: null }]);
    expect(facts?.fieldSizes).toEqual(new Map([['real', 26]]));
  });

  it('fails when a slot an event plays was not read', async () => {
    await expect(readerOf({ events: { findEventsOfLeague: jest.fn().mockResolvedValue([eventRow('e', { seasonSlotIds: ['gone'] })]) } }).readEventFacts('league')).rejects.toThrow('Season slot gone was not among those read');
  });
});

describe('SportLeaguePageReader definitions', () => {
  it('gives each slot definition every provider\'s value for it, named by provider and provider league, and one with none an empty list', async () => {
    const reader = readerOf({
      structure: { findStructure: jest.fn().mockResolvedValue([{ id: 'regular', phase: LeaguePhase.REGULAR, isSynced: true, competitions: [{ id: 'c', slots: [{ id: 'week-1' }, { id: 'week-2' }] }] }]) },
      definitionMappings: { findSlotValuesOfLeague: jest.fn().mockResolvedValue([{ id: 'v', slotDefinitionId: 'week-1', sportLeagueProviderMappingId: 'm-nfl', matchType: SlotProviderMatchType.SEASON_PLACE, providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.REGULAR_SEASON, place: 1 } }]) },
    });

    const phases = await reader.readStructure('league');

    expect(phases?.[0]?.competitions[0]?.slots.map((slot) => [slot.id, slot.providerMappings])).toEqual([
      ['week-1', [{
        id: 'v', matchType: SlotProviderMatchType.SEASON_PLACE, providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.REGULAR_SEASON, place: 1 },
        providerId: 'row-BALLDONTLIE', providerName: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL',
      }]],
      ['week-2', []],
    ]);
  });

  it('lists a position\'s and a division\'s codes by provider league code and then their own', async () => {
    const code = (providerCode: string, sportLeagueProviderMappingId: string) => ({ providerCode, sportLeagueProviderMappingId });
    const reader = readerOf({
      structure: {
        findPositions: jest.fn().mockResolvedValue([{ id: 'qb', code: 'QB' }, { id: 'k', code: 'K' }]),
        findConferences: jest.fn().mockResolvedValue([{ id: 'afc', code: 'AFC', divisions: [{ id: 'east', code: 'EAST' }, { id: 'west', code: 'WEST' }] }]),
      },
      definitionMappings: {
        findPositionCodesOfLeague: jest.fn().mockResolvedValue([{ ...code('QB2', 'm-nfl'), positionId: 'qb' }, { ...code('QB', 'm-nfl'), positionId: 'qb' }, { ...code('QBK', 'm-docs'), positionId: 'qb' }]),
        findConferenceCodesOfLeague: jest.fn().mockResolvedValue({ conferences: [{ ...code('1', 'm-nfl'), conferenceId: 'afc' }], divisions: [{ ...code('E', 'm-docs'), divisionId: 'east' }] }),
      },
    });

    expect((await reader.readPositions('league'))?.map((position) => position.providerCodes.map((each) => `${each.providerLeagueCode}:${each.providerCode}`))).toEqual([['docs:QBK', 'nfl:QB', 'nfl:QB2'], []]);
    const [afc] = await reader.readConferences('league') ?? [];
    expect(afc.providerCodes).toEqual([{ providerCode: '1', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: 'NFL' }]);
    expect(afc.divisions.map((division) => division.providerCodes.map((each) => each.providerCode))).toEqual([['E'], []]);
  });
});

describe('SportLeaguePageReader.readSeasons', () => {
  it('names the current Season, its provider, each champion, and the event and placement of each slot', async () => {
    const slot = (id: string, slotDefinitionId: string): PageSeasonSlotRow => ({
      id, slotDefinitionId, key: id, slotKind: SlotKind.WEEK, weekNumber: 1, name: null, startsAt: NOW, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: null, endsAtPrecision: null, locksAt: null,
      status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null, bracketSeatCount: 0,
    });
    const competition = { sportLeagueCompetitionId: 'definition', code: 'REGULAR', orderIndex: 1, status: SeasonCompetitionStatus.SCHEDULED };
    const seasonRow: PageSeasonRow = {
      id: 'season', sportLeagueId: 'league', name: '2026', championshipYear: 2026, startsAt: NOW, endsAt: NOW, scheduleState: null,
      providerIds: [{ id: 'p', sportLeagueProviderMappingId: 'm-nfl', providerLeagueId: 'nfl', providerSeasonId: '2026' }],
      phases: [{
        id: 'phase', phase: LeaguePhase.REGULAR, isSynced: true, status: SeasonCompetitionStatus.SCHEDULED,
        competitions: [{ ...competition, id: 'won', championParticipantId: 'chiefs', slots: [slot('s-1', 'd-1')] }, { ...competition, id: 'open', championParticipantId: null, slots: [slot('s-2', 'd-2')] }],
      }],
    };
    const reader = readerOf({
      structure: { findSeasons: jest.fn().mockResolvedValue({ currentSeasonId: 'season', seasons: [seasonRow] }) },
      participants: { findNamesInOrder: jest.fn().mockResolvedValue([{ id: 'chiefs', name: 'Kansas City Chiefs' }]) },
      slotPlays: { findEventIdsOnSlots: jest.fn().mockResolvedValue(new Map([['s-1', 'e-1']])) },
      definitionMappings: { findEventsPlacements: jest.fn().mockResolvedValue(new Map([['d-1', { byWindow: true, byConfirmedGames: false }]])) },
    });

    const [season] = await reader.readSeasons('league') ?? [];

    expect(season).toMatchObject({ isCurrent: true, readBySync: true });
    expect(season.providerMappings).toEqual([{ id: 'p', sportLeagueProviderMappingId: 'm-nfl', providerSeasonId: '2026', providerId: 'row-BALLDONTLIE', providerName: 'BALLDONTLIE', providerLeagueId: 'nfl', providerLeagueCode: 'nfl' }]);
    expect(season.phases[0]?.competitions.map((each) => [each.championName, each.slots.map((slot) => [slot.sportEventId, slot.placedByWindow, slot.placedByConfirmedGames])])).toEqual([
      ['Kansas City Chiefs', [['e-1', true, false]]],
      [null, [[null, false, false]]],
    ]);
  });
});

describe('SportLeaguePageReader.readParticipants', () => {
  const participant = (id: string, name: string) => ({ id, name, participantType: ParticipantType.INDIVIDUAL, shortName: null, nationality: null, abbreviation: null, ranking: null, createdAt: NOW });
  const people = { findForLeaguePage: jest.fn().mockResolvedValue([participant('p1', 'Alpha'), participant('p2', 'Beta'), participant('t1', 'Kansas City Chiefs')]) };
  const shown = { findShownIdsOfLeague: jest.fn().mockResolvedValue(new Map([['p1', { externalId: '77', lastSeenAt: NOW }]])) };

  it('names a player\'s team, position and the slot their rating is as of on the current Season\'s roster, and none for one not on it', async () => {
    const reader = readerOf({
      participants: people,
      participantMappings: shown,
      rosters: { findRowsOfSeason: jest.fn().mockResolvedValue([
        { participantId: 'p1', seasonTeamId: 'st', positionId: 'qb', lastSeenAt: NOW, rating: 18.5, ratingAsOfSeasonSlotId: 'slot-5' },
        { participantId: 'p2', seasonTeamId: 'st', positionId: 'qb', lastSeenAt: NOW, rating: null, ratingAsOfSeasonSlotId: null },
      ]) },
      seasons: { findTeamsOfSeason: jest.fn().mockResolvedValue(new Map([['st', 't1']])), findSlotNames: jest.fn().mockResolvedValue(new Map([['slot-5', { name: null, slotKind: SlotKind.WEEK, weekNumber: 5 }]])) },
      structure: { findPositions: jest.fn().mockResolvedValue([{ id: 'qb', code: 'QB' }]) },
    });

    const rows = await reader.readParticipants('league');

    const onTeam = { teamId: 't1', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: NOW };
    expect(rows?.map((row) => [row.participant.id, row.mapping?.externalId ?? null, row.roster])).toEqual([
      ['p1', '77', { ...onTeam, rating: 18.5, ratingAsOf: { seasonSlotId: 'slot-5', name: null, slotKind: SlotKind.WEEK, weekNumber: 5 } }],
      ['p2', null, { ...onTeam, rating: null, ratingAsOf: null }],
      ['t1', null, null],
    ]);
  });

  it('reads no roster for a league with no current Season', async () => {
    const findRowsOfSeason = jest.fn();
    const reader = readerOf({ sportLeagues: { findCurrentSeason: jest.fn().mockResolvedValue({ name: 'NFL', currentSeasonId: null }) }, participants: people, participantMappings: shown, rosters: { findRowsOfSeason } });

    expect((await reader.readParticipants('league'))?.every((row) => row.roster === null)).toBe(true);
    expect(findRowsOfSeason).not.toHaveBeenCalled();
  });
});

describe('SportLeaguePageReader event pages', () => {
  it('lists an event\'s players by team and then name, with the position they hold and their tier in the slot asked about', async () => {
    const player = (id: string, teamId: string) => ({ sportEventParticipantId: `row-${id}`, participantId: id, status: SportEventParticipantStatus.ACTIVE, teamSportEventParticipantId: `row-${teamId}`, teamId: teamId });
    const findPlayerTierNumbers = jest.fn().mockResolvedValue(new Map([['row-a', 2]]));
    const reader = readerOf({
      events: { findEventSeason: jest.fn().mockResolvedValue(eventRow('e')), findPlayerRows: jest.fn().mockResolvedValue([player('b', 'chiefs'), player('c', 'bills'), player('a', 'chiefs')]), findPlayerTierNumbers },
      participants: { findNamesInOrder: jest.fn().mockResolvedValue([['a', 'Adams'], ['b', 'Brown'], ['c', 'Cole'], ['bills', 'Bills'], ['chiefs', 'Chiefs']].map(([id, name]) => ({ id, name }))) },
      rosters: { findPositionIds: jest.fn().mockResolvedValue(new Map([['a', 'qb']])) },
      structure: { findPositions: jest.fn().mockResolvedValue([{ id: 'qb', code: 'QB' }]) },
    });

    const rows = await reader.readEventPlayerField('e', 'slot');

    expect(findPlayerTierNumbers).toHaveBeenCalledWith('e', 'slot');
    expect(rows?.map((row) => [row.teamName, row.name, row.positionCode, row.tierNumber])).toEqual([['Bills', 'Cole', null, null], ['Chiefs', 'Adams', 'QB', 2], ['Chiefs', 'Brown', null, null]]);
    await expect(readerOf({ events: { findEventSeason: jest.fn().mockResolvedValue(eventRow('e')) } }).readEventPlayerField('e')).resolves.toEqual([]);
  });

  it('gives an event\'s page its field by row id with each shown feed id, its runs, and the first active page\'s address', async () => {
    const run = { id: 'run', kind: ProviderSyncKind.FIELD };
    const reader = readerOf({
      events: { findEvent: jest.fn().mockResolvedValue(eventRow('e')) },
      field: { findBySportEvent: jest.fn().mockResolvedValue([
        { id: 'row-2', participantId: 'b', status: SportEventParticipantStatus.ACTIVE, seedNumber: 1 },
        { id: 'row-1', participantId: 'a', status: SportEventParticipantStatus.ACTIVE, oddsToWin: 5.5, ranking: 3 },
      ]) },
      participants: { findNamesInOrder: jest.fn().mockResolvedValue([{ id: 'a', name: 'Adams' }, { id: 'b', name: 'Brown' }]) },
      participantMappings: { findShownIds: jest.fn().mockResolvedValue(new Map([['a', { externalId: '9', lastSeenAt: null }]])) },
      syncRuns: { findLatestOfEvents: jest.fn().mockResolvedValue(new Map([['e', [run]]])) },
      eventPages: { findActiveOfEvents: jest.fn().mockResolvedValue([{ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'super-bowl' }]) },
    });

    const facts = await reader.readEventPageFacts('e');

    expect(facts?.field).toEqual([
      { id: 'row-1', status: SportEventParticipantStatus.ACTIVE, oddsToWin: 5.5, seedNumber: null, ranking: 3, name: 'Adams', mapping: { externalId: '9', lastSeenAt: null } },
      { id: 'row-2', status: SportEventParticipantStatus.ACTIVE, oddsToWin: null, seedNumber: 1, ranking: null, name: 'Brown', mapping: null },
    ]);
    expect(facts).toMatchObject({ latestRuns: [run], eventPagePath: '/play/football/nfl/super-bowl' });
  });

  it('gives an event no page offers and no sync has run for a null address and no runs', async () => {
    const facts = await readerOf({ events: { findEvent: jest.fn().mockResolvedValue(eventRow('e')) } }).readEventPageFacts('e');

    expect(facts).toMatchObject({ latestRuns: [], field: [], eventPagePath: null, tierSources: ['ODDS', 'SEED'] });
  });

  it('fails when the league names a tier profile that is not there', async () => {
    await expect(readerOf({ events: { findEvent: jest.fn().mockResolvedValue(eventRow('e')) }, tierProfiles: { findSources: jest.fn().mockResolvedValue(null) } }).readEventPageFacts('e')).rejects.toThrow('Tier profile tiers was not found');
  });

  it('answers the events on Season slots as their owner reads them', async () => {
    const findSlotEvents = jest.fn().mockResolvedValue([{ id: 'e' }]);

    await expect(readerOf({ events: { findSlotEvents } }).readSlotEvents(['e'])).resolves.toEqual([{ id: 'e' }]);
    expect(findSlotEvents).toHaveBeenCalledWith(['e']);
  });
});

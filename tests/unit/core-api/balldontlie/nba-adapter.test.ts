import { Credential } from '../../../../packages/core-api/src/core/config';
import { StartPrecision, SyncRowFailureReason } from '@poolmaster/shared/domain';
import { isRoundlessPostseason, ParticipantType, ProviderEventIdKind, ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderSeasonScheduleReader } from '../../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { registryWith } from '../../../support/fake-sport-data-provider';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { nbaGames, nbaPlayInGames, nbaRoutes } from '../../../support/balldontlie-nba-routes';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { playIn, mappedSeasonTypes, post } from '../../../support/provider-places';
import { feedMappingOf, syncedBy } from '../../../support/selected-mapping';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's NBA playoffs reads against a fake BALLDONTLIE that checks every request it
 * sends, and every reply it is given, against the vendor's published NBA document (see
 * balldontlie-fake-api.ts), from the NBA fixtures balldontlie-nba-routes.ts serves: the 2025
 * Finals (the 2024 season's), Oklahoma City over Indiana in seven, the 2025 season's first round
 * under way, and a whole 2023 bracket whose Finals are two games in, with the third live.
 * Fixtures holding only a round's games read as that season's first round. The basketball lists also read the NCAA tournaments and the WNBA, served empty.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 12);

function setup(routes: Record<string, FakeRoute> = nbaRoutes, now = NOW): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: ['nba', 'ncaab', 'ncaaw', 'wnba'], apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let clock = now;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
    now: () => new Date(clock),
    sleep: (ms) => { clock += ms; return Promise.resolve(); },
  });
  return {
    adapter,
    api,
    restore: () => {
      global.fetch = originalFetch;
      // Every request the adapter sent, and every reply it read, fitted the vendor document.
      expect(api.violations).toEqual([]);
    },
  };
}

/** The NBA requests sent, leaving out the NCAA and WNBA reads the basketball lists also make. */
const requestLine = (api: FakeBalldontlie) => api.requests
  .filter((request) => request.path.startsWith('/nba/'))
  .map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);
const seasonsRead = (api: FakeBalldontlie) => requestLine(api).map((line) => /seasons\[\]=(\d+)/.exec(line)?.[1]);

describe('BalldontlieAdapter (NBA playoffs)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  describe('getUpcomingEvents', () => {
    it('lists a Season\'s playoffs as one slate under its provider season id, and no round as an event of its own, reading its playoff games and its play-in games', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('nba'), seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2024' })).rows;

      expect(events.map((event) => [event.externalId, event.idKind, event.name, event.providerLeagueCode])).toEqual([['2024', ProviderEventIdKind.SEASON_SLATE, undefined, 'nba']]);
      expect(requestLine(harness.api)).toEqual([
        '/nba/v1/games?seasons[]=2024&season_type=playoffs&per_page=100',
        '/nba/v1/games?seasons[]=2024&season_type=playin&per_page=100',
      ]);
    });

    it('stamps the slate and its teams with the sport of the Provider league row each read is handed, so changing the row changes the next read with nothing rebuilt', async () => {
      const otherSport = balldontlieLeague('nba', { sport: Sport.HOCKEY });
      const harness = setup(nbaRoutes, NOW);
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.HOCKEY, undefined, { providerLeague: otherSport, seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2024' })).rows;
      const details = await harness.adapter.getEventDetails('2024', { ...feedScope('nba', '2024'), providerLeague: otherSport });

      expect(events.map((event) => event.sport)).toEqual([Sport.HOCKEY]);
      expect(details?.sport).toBe(Sport.HOCKEY);
      expect(new Set(details?.participants.map((participant) => participant.sport))).toEqual(new Set([Sport.HOCKEY]));
      // The row now says hockey, so a read of it for basketball is refused.
      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: otherSport, seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2024' })).rejects.toThrow();
    });

    it('refuses a schedule read that names no Season, rather than working one out from a date range or the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, { from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeague: balldontlieLeague('nba'), seasonTypes: mappedSeasonTypes('nba') })).rejects.toThrow('by Season');
      expect(seasonsRead(harness.api)).toEqual([]);
    });

    it('refuses a provider season id that is not a four-digit season, asking the vendor nothing', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('nba'), seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2025-26' })).rejects.toThrow('2025-26');
      expect(seasonsRead(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says, so a Season that opened last autumn is read in spring', async () => {
      const harness = setup(nbaRoutes, Date.UTC(2026, 3, 20));
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('nba'), seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2025' })).rows;

      expect(events.map((event) => event.externalId)).toEqual(['2025']);
      expect(seasonsRead(harness.api)).toEqual(['2025', '2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a finished playoffs from its play-in to its Finals, with the play-in teams and both Finals teams', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2024', feedScope('nba', '2024'));

      expect(detail).toMatchObject({
        externalId: '2024',
        sport: Sport.BASKETBALL,
        startDate: new Date('2025-04-16T02:00:00Z'),
        end: { at: new Date('2025-06-23T00:30:00Z'), precision: StartPrecision.DATE_TIME },
      });
      expect(detail?.participants.map((team) => team.externalId)).toEqual(['10', '18', '6', '20', '21', '12']);
      expect(detail?.participants.find((team) => team.externalId === '21')).toMatchObject({ name: 'Oklahoma City Thunder', abbreviation: 'OKC', conference: { providerCode: 'West', divisionProviderCode: 'Northwest' } });
      expect(requestLine(harness.api)).toEqual([
        '/nba/v1/games?seasons[]=2024&season_type=playoffs&per_page=100',
        '/nba/v1/games?seasons[]=2024&season_type=playin&per_page=100',
      ]);
    });

    it('reads a season during play-in week, before the vendor lists any series game, as its playoffs with the play-in place and its games, in the season list and the event alike', async () => {
      const playInWeek: FakeRoute = (request) => pagedRoute(request.query.get('season_type') === 'playin' ? nbaPlayInGames : [], (row, query) => query.getAll('seasons[]').map(Number).includes(row.season))(request);
      const harness = setup({ ...nbaRoutes, '/nba/v1/games': playInWeek });
      restore = harness.restore;

      const listed = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('nba'), seasonTypes: mappedSeasonTypes('nba'), providerSeasonId: '2024' })).rows;
      const detail = await harness.adapter.getEventDetails('2024', feedScope('nba', '2024'));

      expect(listed.map((event) => [event.externalId, event.providerSlots.map((play) => play.place)])).toEqual([['2024', [playIn()]]]);
      expect(detail?.providerSlots).toEqual([
        { place: playIn(), startsAt: new Date('2025-04-16T02:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2025-04-17T01:30:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, gameIds: ['18443001', '18443002'] },
      ]);
      expect(detail?.games?.map((game) => game.slotPlace)).toEqual([playIn(), playIn()]);
      expect(detail?.participants.map((team) => team.externalId)).toEqual(['10', '18', '6', '20']);
    });

    it('gives each play-in game as a single game placed by the play-in code, and the play-in as one coded place, whatever the vendor\'s postseason mark on it', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2024', feedScope('nba', '2024'));

      expect(detail?.games?.filter((game) => game.slotPlace !== undefined && !isRoundlessPostseason(game.slotPlace)).map((game) => [game.slotPlace, game.games, game.teams?.homeExternalId, game.teams?.awayExternalId])).toEqual([
        [playIn(), [{ providerGameId: '18443001', gameNumber: 1 }], '10', '18'],
        [playIn(), [{ providerGameId: '18443002', gameNumber: 1 }], '6', '20'],
      ]);
      expect(detail?.providerSlots.filter((play) => play.place !== null && !isRoundlessPostseason(play.place))).toEqual([
        { place: playIn(), startsAt: new Date('2025-04-16T02:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2025-04-17T01:30:00Z'), endsAtPrecision: StartPrecision.DATE_TIME, gameIds: ['18443001', '18443002'] },
      ]);
    });

    it('gives a playoffs under way with the teams its games have so far, starting on the day of a game with no tip-off time yet', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('nba', '2025'));

      expect(detail).toMatchObject({ end: { at: new Date('2026-04-21T00:00:00Z'), precision: StartPrecision.DATE_TIME } });
      expect(detail?.participants).toHaveLength(4);
    });

    it('gives a playoffs under way each series as a game marked the postseason with no round (its match is the stored one its teams hold, #3214), Game 1\'s home team at home, with no bracket and no standings read', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('nba', '2025'));

      expect(detail?.games?.map((game) => [game.slotPlace, game.teams?.homeExternalId, game.teams?.awayExternalId])).toEqual([
        [post(), '20', '6'],
        [post(), '8', '10'],
      ]);
      expect(requestLine(harness.api).filter((line) => line.startsWith('/nba/v1/standings'))).toEqual([]);
    });

    it('gives a whole playoffs no bracket or seed of its own and reads no standings: the Season\'s seats are the bracket, and a root admin sets its seeds', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2023', feedScope('nba', '2023'));

      expect(detail?.participants.every((participant) => participant.seed === undefined)).toBe(true);
      expect(detail).not.toHaveProperty('rounds');
      expect(detail?.games).toHaveLength(15);
      expect(requestLine(harness.api).filter((line) => line.startsWith('/nba/v1/standings'))).toEqual([]);
    });

    it('gives nothing for a season whose playoffs have no game yet', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('2026', feedScope('nba', '2026'))).resolves.toBeNull();
    });
  });

  it('lists every NBA team as a participant alongside the NCAA teams', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = (await harness.adapter.getLeagueParticipants(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2025' })).rows;

    expect(teams).toHaveLength(8);
    expect(teams[0]).toMatchObject({ externalId: '21', name: 'Oklahoma City Thunder', sport: Sport.BASKETBALL });
    expect(requestLine(harness.api)).toEqual(['/nba/v1/teams?']);
  });

  it('gives every game of a playoffs in the GAME category, so the writer can count each series\' wins', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2024', feedScope('nba', '2024'));

    expect(result).toMatchObject({ category: 'GAME' });
    const scores = result.category === 'GAME' ? result.games : [];
    // The Finals' seven games and the season's two play-in games.
    expect(scores).toHaveLength(9);
    expect(scores.find((score) => score.providerGameId === '18443001')).toMatchObject({ gameNumber: 1, homeTeamExternalId: '10', awayTeamExternalId: '18', homeScore: 121, awayScore: 116 });
    expect(scores.find((score) => score.providerGameId === '18444001')).toEqual({
      providerGameId: '18444001',
      gameNumber: 1,
      homeTeamExternalId: '21',
      awayTeamExternalId: '12',
      state: ProviderGameState.FINAL,
      homeScore: 110,
      awayScore: 111,
    });
  });

  it('gives a game not yet under way no score, though the vendor shows it 0-0', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2025', feedScope('nba', '2025'));

    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.state, game.homeScore, game.awayScore]) : []).toEqual([
      ['18450001', ProviderGameState.FINAL, 112, 98],
      ['18450002', ProviderGameState.FINAL, 101, 108],
      ['18450003', ProviderGameState.IN_PROGRESS, 54, 49],
      ['18450004', ProviderGameState.SCHEDULED, null, null],
    ]);
  });

  it('reads every page of a season\'s playoff games', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ ...nbaGames[0], id: 500000 + index }));
    const harness = setup({ ...nbaRoutes, '/nba/v1/games': pagedRoute(many, (_row, query) => query.get('season_type') === 'playoffs') });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2024', feedScope('nba', '2024'));

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    // Two pages of playoff games, and one empty page of play-in games.
    expect(harness.api.requests).toHaveLength(3);
  });

  it('answers a game the vendor sends without the teams it is between as unread under its id, beside the games that read', async () => {
    // Sent as JSON, a side left undefined is a game with no `home_team` at all.
    const harness = setup({ ...nbaRoutes, '/nba/v1/games': pagedRoute([{ ...nbaGames[0], home_team: undefined }, nbaGames[1]]) });
    restore = harness.restore;

    const scores = await harness.adapter.getLiveScores('2024', feedScope('nba', '2024'));
    if (scores.category !== 'GAME') throw new Error('The NBA answers game scores.');

    // The fake answers the play-in's read and the playoffs' with the same list.
    expect([...new Set(scores.games.map((game) => game.providerGameId))]).toEqual([String(nbaGames[1].id)]);
    expect(scores.unreadGames[0]).toMatchObject({ failedRow: { externalId: '18444001', failureReason: SyncRowFailureReason.UNREADABLE, error: 'game 18444001 has no home_team' }, teams: null });
  });

  it('imports into a sport league synced to the BALLDONTLIE nba league only the playoffs of the provider season it is asked for', async () => {
    const harness = setup();
    restore = harness.restore;
    const league = {
      name: 'NBA Playoffs', sport: Sport.BASKETBALL, participantType: ParticipantType.TEAM,
      syncProviders: syncedBy(feedMappingOf(balldontlieLeague('nba'), 'mapping')),
    };
    // The league's slot mappings name the play-in and the postseason, so those are what is read (#2442);
    // no slot of the league is placed by a date window (#2155).
    const reads = {
      findFeedSource: jest.fn(async () => league),
      findSeasonTypes: jest.fn(async () => mappedSeasonTypes('nba')),
      findDateWindowSpan: jest.fn(async () => null),
    };
    const service = new ProviderSeasonScheduleReader({ syncs: reads, definitionMappings: reads, seasons: reads }, registryWith(harness.adapter));

    const events = (await service.listSeasonEvents('league', '2023')).rows;

    expect(events.map((event) => event.externalId)).toEqual(['2023']);
  });
});

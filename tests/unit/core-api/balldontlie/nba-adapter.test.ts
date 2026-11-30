import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderSeasonScheduleReader } from '../../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { registryWith } from '../../../support/fake-sport-data-provider';
import { asPrismaClient } from '../../../support/prisma-double';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { nbaGames, nbaRoutes } from '../../../support/balldontlie-nba-routes';
import { BALLDONTLIE_TEST_LEAGUES } from '../../../support/balldontlie-provider-rows';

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
    connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600 }),
    apiKey: API_KEY,
    leagues: BALLDONTLIE_TEST_LEAGUES,
    now: () => clock,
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
    it('lists each season\'s playoffs starting in the range, and no round as an event of its own, reading the seasons whose playoffs fall in its years and only their playoff games', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, { from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeagueCode: 'nba' });

      expect(events.map((event) => [event.externalId, event.name, event.status])).toEqual([
        ['nba-2024-postseason', 'NBA Playoffs', 'COMPLETED'],
        ['nba-2025-postseason', 'NBA Playoffs', 'IN_PROGRESS'],
      ]);
      expect(events.map((event) => event.providerLeagueCode)).toEqual(['nba', 'nba']);
      expect(requestLine(harness.api)).toEqual([
        '/nba/v1/games?seasons[]=2024&season_type=playoffs&per_page=100',
        '/nba/v1/games?seasons[]=2025&season_type=playoffs&per_page=100',
      ]);
    });

    it('leaves out playoffs read for the range\'s years whose first game starts outside it', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeagueCode: 'nba' });

      expect(events.map((event) => event.externalId)).toEqual(['nba-2025-postseason']);
      expect(seasonsRead(harness.api)).toEqual(['2025']);
    });

    it('reads no season when the range is too wide to walk and no Season is named, rather than guessing one from the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, { from: new Date('1900-01-01T00:00:00Z'), to: new Date('2999-12-31T00:00:00Z') }, { providerLeagueCode: 'nba' });

      expect(events).toEqual([]);
      expect(seasonsRead(harness.api)).toEqual([]);
    });

    it('refuses a provider season id that is not a four-digit season, asking the vendor nothing', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeagueCode: 'nba', providerSeasonId: '2025-26' })).rejects.toThrow('2025-26');
      expect(seasonsRead(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says, so a Season that opened last autumn is read in spring', async () => {
      const harness = setup(nbaRoutes, Date.UTC(2026, 3, 20));
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeagueCode: 'nba', providerSeasonId: '2025' });

      expect(events.map((event) => event.externalId)).toEqual(['nba-2025-postseason']);
      expect(seasonsRead(harness.api)).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a finished playoffs with both Finals teams, done once a side has won four of the last series', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('nba-2024-postseason', null);

      expect(detail).toMatchObject({
        externalId: 'nba-2024-postseason',
        sport: Sport.BASKETBALL,
        status: 'COMPLETED',
        fieldLocked: true,
        startDate: new Date('2025-06-06T00:30:00Z'),
        endDate: new Date('2025-06-23T00:30:00Z'),
      });
      expect(detail?.participants.map((team) => [team.externalId, team.name, team.abbreviation, team.conference])).toEqual([
        ['21', 'Oklahoma City Thunder', 'OKC', { providerCode: 'West', divisionProviderCode: 'Northwest' }],
        ['12', 'Indiana Pacers', 'IND', { providerCode: 'East', divisionProviderCode: 'Central' }],
      ]);
      expect(requestLine(harness.api)).toEqual(['/nba/v1/games?seasons[]=2024&season_type=playoffs&per_page=100']);
    });

    it('gives a playoffs under way with the teams its games have so far, starting on the day of a game with no tip-off time yet', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('nba-2025-postseason', null);

      expect(detail).toMatchObject({ status: 'IN_PROGRESS', endDate: new Date('2026-04-21T00:00:00Z') });
      expect(detail?.participants).toHaveLength(4);
    });

    it('gives a playoffs under way no bracket and reads no standings while its first round is not all out', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('nba-2025-postseason', null);

      expect(detail?.bracket).toBeUndefined();
      expect(detail?.games?.map((game) => [game.roundNumber, game.homeTeamExternalId, game.awayTeamExternalId])).toEqual([
        [1, '20', '6'],
        [1, '8', '10'],
      ]);
      expect(requestLine(harness.api).filter((line) => line.startsWith('/nba/v1/standings'))).toEqual([]);
    });

    it('seeds the bracket by conference, West first, the play-in\'s 7 and 8 seeds placed by whom they meet, not by their standings rank', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('nba-2023-postseason', null);

      const team = (id: number) => String(id);
      // New Orleans ranked 7th in the West but lost the play-in to the Lakers, so meets Oklahoma City as the 8 seed.
      expect(detail?.bracket?.filter((match) => match.roundNumber === 1).map((match) => [match.matchNumber, match.regionLabel, match.homeTeamExternalId, match.awayTeamExternalId])).toEqual([
        [1, 'West', team(21), team(19)],
        [2, 'West', team(13), team(7)],
        [3, 'West', team(18), team(24)],
        [4, 'West', team(8), team(14)],
        [5, 'East', team(2), team(16)],
        [6, 'East', team(6), team(22)],
        [7, 'East', team(17), team(12)],
        [8, 'East', team(20), team(23)],
      ]);
      expect(detail?.bracket?.filter((match) => match.roundNumber > 1).map((match) => [match.matchNumber, match.roundNumber, match.regionLabel, match.advancesTo?.roundNumber ?? null, match.advancesTo?.matchNumber ?? null])).toEqual([
        [1, 2, 'West', 3, 1], [2, 2, 'West', 3, 1], [3, 2, 'East', 3, 2], [4, 2, 'East', 3, 2], [1, 3, 'West', 4, 1], [2, 3, 'East', 4, 1], [1, 4, null, null, null],
      ]);
      expect(detail?.rounds).toBe(4);
      expect(detail?.games).toHaveLength(15);
      expect(requestLine(harness.api)).toContain('/nba/v1/standings?season=2023');
    });

    it('gives nothing for a season whose playoffs have no game yet', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('nba-2026-postseason', null)).resolves.toBeNull();
    });
  });

  it('lists every NBA team as a participant alongside the NCAA teams', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = await harness.adapter.getParticipants(Sport.BASKETBALL);

    expect(teams).toHaveLength(8);
    expect(teams[0]).toMatchObject({ externalId: '21', name: 'Oklahoma City Thunder', sport: Sport.BASKETBALL, metadata: {} });
    expect(requestLine(harness.api)).toEqual(['/nba/v1/teams?']);
  });

  it('gives every game of a playoffs in the GAME category, under the playoffs\' id, so the writer can count each series\' wins', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('nba-2024-postseason', null);

    expect(result).toMatchObject({ category: 'GAME', externalEventId: 'nba-2024-postseason' });
    const scores = result.category === 'GAME' ? result.games : [];
    expect(scores).toHaveLength(7);
    expect(scores[0]).toEqual({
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

    const result = await harness.adapter.getLiveScores('nba-2025-postseason', null);

    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.state, game.homeScore, game.awayScore]) : []).toEqual([
      ['18450001', ProviderGameState.FINAL, 112, 98],
      ['18450002', ProviderGameState.FINAL, 101, 108],
      ['18450003', ProviderGameState.IN_PROGRESS, 54, 49],
      ['18450004', ProviderGameState.SCHEDULED, null, null],
    ]);
  });

  it('reads every page of a season\'s playoff games', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ ...nbaGames[0], id: 500000 + index }));
    const harness = setup({ ...nbaRoutes, '/nba/v1/games': pagedRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('nba-2024-postseason', null);

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(harness.api.requests).toHaveLength(2);
  });

  it('refuses a game the vendor sends without the teams it is between, naming the game', async () => {
    // Sent as JSON, a side left undefined is a game with no `home_team` at all.
    const harness = setup({ ...nbaRoutes, '/nba/v1/games': pagedRoute([{ ...nbaGames[0], home_team: undefined }]) });
    restore = harness.restore;

    await expect(harness.adapter.getLiveScores('nba-2024-postseason', null)).rejects.toThrow('game 18444001 has no home_team');
  });

  it('imports into a sport league synced to the BALLDONTLIE nba league only the playoffs of the provider season it is asked for', async () => {
    const harness = setup();
    restore = harness.restore;
    const league = {
      id: 'league', name: 'NBA Playoffs', sport: { sport: Sport.BASKETBALL },
      selectedProviderMapping: { id: 'mapping', providerLeague: { id: 'provider-league', code: 'nba', name: 'NBA', provider: { code: 'BALLDONTLIE', name: 'BALLDONTLIE' } } },
    };
    const prisma = { sportLeague: { findUnique: jest.fn().mockResolvedValue(league) } };
    const service = new ProviderSeasonScheduleReader(asPrismaClient(prisma), registryWith(harness.adapter));

    const events = await service.listSeasonEvents('league', '2023');

    expect(events.map((event) => event.externalId)).toEqual(['nba-2023-postseason']);
  });
});

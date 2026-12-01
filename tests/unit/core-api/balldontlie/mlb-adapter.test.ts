import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_TEST_LEAGUES } from '../../../support/balldontlie-provider-rows';

/**
 * The adapter's MLB reads against a fake BALLDONTLIE that checks every request it sends, and
 * every reply it is given, against the vendor's published MLB document (see
 * balldontlie-fake-api.ts). The replies are the fixtures in tests/fixtures/balldontlie/mlb.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 10);

const gameRow = z.looseObject({ id: z.number(), season: z.number(), postseason: z.boolean(), date: z.string() });
const gamesIn = (file: string) => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture('mlb', file)).data;
const games = [...gamesIn('games-2025-postseason.json'), ...gamesIn('games-2026-postseason-partial.json')];

/** Games as the vendor filters them: by season, and by postseason when asked. */
const gamesRoute: FakeRoute = pagedRoute(games, (row, query) => {
  const seasons = query.getAll('seasons[]').map(Number);
  const postseason = query.get('postseason');
  return (seasons.length === 0 || seasons.includes(row.season)) && (postseason === null || String(row.postseason) === postseason);
});

const defaultRoutes: Record<string, FakeRoute> = {
  '/mlb/v1/games': gamesRoute,
  '/mlb/v1/teams': () => ({ body: readBalldontlieFixture('mlb', 'teams.json') }),
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes, now = NOW, logger?: FastifyBaseLogger): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: 'mlb', apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let clock = now;
  const adapter = new BalldontlieAdapter({
    connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600 }),
    apiKey: API_KEY,
    leagues: BALLDONTLIE_TEST_LEAGUES,
    now: () => clock,
    sleep: (ms) => { clock += ms; return Promise.resolve(); },
    ...(logger && { logger }),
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

const requestLine = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);
const seasonsRead = (api: FakeBalldontlie) => requestLine(api).map((line) => /seasons\[\]=(\d+)/.exec(line)?.[1]);

describe('BalldontlieAdapter (MLB)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
  });

  describe('getUpcomingEvents', () => {
    it('lists each postseason starting in the range, reading the seasons of the years it covers, and no event per round of it', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASEBALL, { from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeagueCode: 'mlb' });

      expect(events.map((event) => [event.externalId, event.name, event.status])).toEqual([
        ['mlb-2025-postseason', 'MLB Postseason', 'COMPLETED'],
        ['mlb-2026-postseason', 'MLB Postseason', 'IN_PROGRESS'],
      ]);
      expect(requestLine(harness.api)).toEqual([
        '/mlb/v1/games?seasons[]=2025&postseason=true&per_page=100',
        '/mlb/v1/games?seasons[]=2026&postseason=true&per_page=100',
      ]);
    });

    it('reads no season when neither a usable range nor a Season is named, rather than guessing one from the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = await harness.adapter.getUpcomingEvents(Sport.BASEBALL, undefined, { providerLeagueCode: 'mlb' });

      expect(events).toEqual([]);
      expect(seasonsRead(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says', async () => {
      const harness = setup(defaultRoutes, Date.UTC(2026, 1, 1));
      restore = harness.restore;

      await harness.adapter.getUpcomingEvents(Sport.BASEBALL, undefined, { providerLeagueCode: 'mlb', providerSeasonId: '2025' });

      expect(seasonsRead(harness.api)).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a finished postseason with its twelve teams, by the feed\'s raw ids, from its games alone', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('mlb-2025-postseason', null);

      expect(detail).toMatchObject({ externalId: 'mlb-2025-postseason', sport: Sport.BASEBALL, status: 'COMPLETED', fieldLocked: true, rounds: 4 });
      expect(detail?.participants).toHaveLength(12);
      expect(detail?.participants[0]).toMatchObject({ externalId: '10', name: 'New York Yankees', abbreviation: 'NYY' });
      expect(detail?.games).toHaveLength(11);
      expect(requestLine(harness.api)).toEqual(['/mlb/v1/games?seasons[]=2025&postseason=true&per_page=100']);
    });

    it('gives each series as a game and no bracket or seed of its own, reading no standings: the Season\'s seats are the bracket, and a root admin sets its seeds', async () => {
      // The Wild Card Series alone: Toronto, Seattle, Milwaukee and Philadelphia have no game yet.
      const wildCard = games.filter((game) => game.date < '2025-10-04');
      const harness = setup({ ...defaultRoutes, '/mlb/v1/games': pagedRoute(wildCard) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('mlb-2025-postseason', null);

      expect(detail?.participants).toHaveLength(8);
      expect(detail?.participants.every((participant) => participant.seed === undefined)).toBe(true);
      expect(detail?.games).toHaveLength(4);
      expect(detail?.bracket).toBeUndefined();
      expect(requestLine(harness.api).filter((line) => !line.startsWith('/mlb/v1/games'))).toEqual([]);
    });

    it('gives nothing for a postseason the vendor has no games in yet', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('mlb-2027-postseason', null)).resolves.toBeNull();
    });
  });

  it('lists every MLB team as a baseball participant', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = await harness.adapter.getParticipants(Sport.BASEBALL);

    expect(teams).toHaveLength(12);
    expect(teams[0]).toMatchObject({ externalId: '14', name: 'Toronto Blue Jays', sport: Sport.BASEBALL, conference: { providerCode: 'American' } });
    expect(requestLine(harness.api)).toEqual(['/mlb/v1/teams?']);
  });

  it('keeps only the asked season\'s postseason games even when the vendor ignores the season and postseason filters', async () => {
    const regularSeason = { ...games.find((row) => row.season === 2026), id: 5066999, postseason: false };
    const harness = setup({ ...defaultRoutes, '/mlb/v1/games': pagedRoute([...games, regularSeason]) });
    restore = harness.restore;

    const detail = await harness.adapter.getEventDetails('mlb-2026-postseason', null);
    const result = await harness.adapter.getLiveScores('mlb-2026-postseason', null);

    expect(detail).toMatchObject({ externalId: 'mlb-2026-postseason', status: 'IN_PROGRESS' });
    expect(detail?.participants).toHaveLength(8);
    expect(result.category === 'GAME' ? result.games.map((game) => game.providerGameId) : []).toEqual(['5066001', '5066002', '5066003']);
  });

  it('gives every game of a postseason in the GAME category, runs as scores, leaving out a game in an unknown state', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('mlb-2026-postseason', null);

    expect(result).toMatchObject({ category: 'GAME', externalEventId: 'mlb-2026-postseason' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.homeTeamExternalId, game.state, game.homeScore, game.awayScore]) : []).toEqual([
      ['5066001', '10', ProviderGameState.FINAL, 4, 1],
      ['5066002', '18', ProviderGameState.IN_PROGRESS, 2, 2],
      ['5066003', '22', ProviderGameState.SCHEDULED, null, null],
    ]);
  });

  it('reads every page of a postseason\'s games, so the writer counts every game of each series', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ ...games[0], id: 600000 + index }));
    const harness = setup({ ...defaultRoutes, '/mlb/v1/games': pagedRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('mlb-2025-postseason', null);

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(harness.api.requests).toHaveLength(2);
  });
});

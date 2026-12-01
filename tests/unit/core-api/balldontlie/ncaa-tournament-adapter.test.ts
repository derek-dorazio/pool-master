import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { ncaaFullBracket } from '../../../support/ncaa-full-bracket';
import { BALLDONTLIE_TEST_LEAGUES } from '../../../support/balldontlie-provider-rows';

/**
 * The adapter's NCAA basketball tournament reads, men's and women's, against a fake BALLDONTLIE
 * that checks every request it sends, and every reply it is given, against the vendor's
 * published NCAAB and NCAAW documents (see balldontlie-fake-api.ts). The replies are the
 * fixtures in tests/fixtures/balldontlie/ncaab and ncaaw.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 10);

const bracketRow = z.looseObject({ season: z.number() });
type BracketRow = z.infer<typeof bracketRow>;
const bracketIn = (file: string, league = 'ncaab') => z.object({ data: z.array(bracketRow) }).parse(readBalldontlieFixture(league, file)).data;
const brackets = [...bracketIn('bracket-2025.json'), ...bracketIn('bracket-2026-partial.json')];
const womensBrackets = bracketIn('bracket-2025.json', 'ncaaw');

/** A season's bracket games as the vendor pages them: `cursor` is how many rows came before. */
function bracketRoute(rows: readonly BracketRow[]): FakeRoute {
  return ({ query }) => {
    const season = Number(query.get('season'));
    const selected = rows.filter((row) => row.season === season);
    const perPage = Number(query.get('per_page') ?? '25');
    const start = Number(query.get('cursor') ?? '0');
    const more = selected.length > start + perPage;
    return { body: { data: selected.slice(start, start + perPage), meta: { per_page: perPage, ...(more ? { next_cursor: start + perPage } : {}) } } };
  };
}

const defaultRoutes: Record<string, FakeRoute> = {
  '/ncaab/v1/bracket': bracketRoute(brackets),
  '/ncaab/v1/teams': () => ({ body: readBalldontlieFixture('ncaab', 'teams.json') }),
  '/ncaaw/v1/bracket': bracketRoute(womensBrackets),
  '/ncaaw/v1/teams': () => ({ body: readBalldontlieFixture('ncaaw', 'teams.json') }),
  // The basketball lists read the NBA too; nba-adapter.test.ts covers what it gives.
  '/nba/v1/games': () => ({ body: { data: [], meta: { per_page: 100 } } }),
  '/nba/v1/teams': () => ({ body: { data: [] } }),
  '/wnba/v1/games': () => ({ body: { data: [], meta: { per_page: 100 } } }),
  '/wnba/v1/teams': () => ({ body: { data: [] } }),
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes, now = NOW): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: ['ncaab', 'ncaaw', 'nba', 'wnba'], apiKey: API_KEY, routes });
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

/** The NCAA requests sent, leaving out the NBA and WNBA reads the basketball lists also make. */
const requestLine = (api: FakeBalldontlie) => api.requests.filter((request) => request.path.startsWith('/ncaa')).map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);
const seasonsRead = (api: FakeBalldontlie, league: string) => requestLine(api).filter((line) => line.startsWith(`/${league}/`)).map((line) => /season=(\d+)/.exec(line)?.[1]);

describe('BalldontlieAdapter (NCAA basketball tournaments)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  describe('getUpcomingEvents', () => {
    it('lists each league\'s tournament starting in the range, men\'s then women\'s, reading the season that starts the year before', async () => {
      const harness = setup();
      restore = harness.restore;

      const range = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') };
      const events = [
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeagueCode: 'ncaab' }),
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeagueCode: 'ncaaw' }),
      ];

      expect(events.map((event) => [event.externalId, event.name, event.status])).toEqual([
        ['ncaab-2025-tournament', 'NCAA Men\'s Tournament', 'COMPLETED'],
        ['ncaaw-2025-tournament', 'NCAA Women\'s Tournament', 'COMPLETED'],
      ]);
      expect([...requestLine(harness.api)].sort()).toEqual(['/ncaab/v1/bracket?season=2025&per_page=100', '/ncaaw/v1/bracket?season=2025&per_page=100']);
    });

    it('reads no season when neither a usable range nor a Season is named, rather than guessing one from the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      const range = { from: new Date('1900-01-01T00:00:00Z'), to: new Date('2999-12-31T00:00:00Z') };
      const events = [
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeagueCode: 'ncaab' }),
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeagueCode: 'ncaaw' }),
      ];

      expect(events).toEqual([]);
      expect(seasonsRead(harness.api, 'ncaab')).toEqual([]);
      expect(seasonsRead(harness.api, 'ncaaw')).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says', async () => {
      const harness = setup(defaultRoutes, Date.UTC(2026, 9, 31));
      restore = harness.restore;

      const events = [
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeagueCode: 'ncaab', providerSeasonId: '2025' }),
        ...await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeagueCode: 'ncaaw', providerSeasonId: '2025' }),
      ];

      expect(events.map((event) => event.externalId)).toEqual(['ncaab-2025-tournament', 'ncaaw-2025-tournament']);
      expect(seasonsRead(harness.api, 'ncaab')).toEqual(['2025']);
      expect(seasonsRead(harness.api, 'ncaaw')).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a tournament with every team its bracket has decided so far, each with its seed, the First Four\'s teams among them, and the First Four as its first round', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('ncaab-2025-tournament', null);

      expect(detail).toMatchObject({ externalId: 'ncaab-2025-tournament', sport: Sport.BASKETBALL, rounds: 7, status: 'COMPLETED' });
      expect(detail?.participants).toHaveLength(7);
      expect(detail?.participants.map((team) => team.name)).toContain('Texas Longhorns');
      expect(detail?.participants.find((team) => team.name === 'Duke Blue Devils')?.seed).toBe(1);
      expect(requestLine(harness.api)).toEqual(['/ncaab/v1/bracket?season=2025&per_page=100']);
    });

    it('gives a women\'s tournament from the women\'s bracket, its teams under the women\'s ids', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('ncaaw-2025-tournament', null);

      expect(detail).toMatchObject({ externalId: 'ncaaw-2025-tournament', name: 'NCAA Women\'s Tournament', rounds: 7 });
      expect(detail?.participants).toHaveLength(7);
      expect(detail?.participants.map((team) => team.externalId)).toEqual(['2390', '2569', '41', '2636', '150', '2655', '2579']);
      expect(requestLine(harness.api)).toEqual(['/ncaaw/v1/bracket?season=2025&per_page=100']);
    });

    it('gives a men\'s tournament before the First Four every team, the First Four\'s among them, its games and its whole bracket with the First Four as round 1', async () => {
      const harness = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute(bracketRow.array().parse(ncaaFullBracket())) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('ncaab-2025-tournament', null);

      // Two First Four games in this bracket: 62 teams placed straight into the round of 64, and 4 who play in.
      expect(detail?.participants).toHaveLength(66);
      expect(detail?.games).toHaveLength(32);
      expect(detail?.bracket).toHaveLength(65);
      expect(detail?.bracket?.filter((match) => match.roundNumber === 1).map((match) => match.advancesTo?.roundNumber)).toEqual([2, 2]);
    });

    it('gives a women\'s tournament no bracket, since the women\'s bracket names no region', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('ncaaw-2025-tournament', null);

      expect(detail?.bracket).toBeUndefined();
      expect(detail?.games?.every((game) => (game.roundNumber ?? 0) >= 1)).toBe(true);
    });

    it('gives nothing for a season whose bracket the vendor has not published', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('ncaab-2027-tournament', null)).resolves.toBeNull();
    });
  });

  it('lists every Division I team in both leagues as a participant, a school\'s men\'s and women\'s teams apart', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = await harness.adapter.getParticipants(Sport.BASKETBALL);

    expect(teams.map((team) => [team.externalId, team.name])).toEqual([
      ['150', 'Duke Blue Devils'],
      ['57', 'Florida Gators'],
      ['2561', 'Siena Saints'],
      ['41', 'UConn Huskies'],
      ['150', 'Duke Blue Devils'],
    ]);
    expect([...requestLine(harness.api)].sort()).toEqual(['/ncaab/v1/teams?', '/ncaaw/v1/teams?']);
  });

  it('gives a tournament\'s game scores in the GAME category, under the tournament\'s id', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('ncaab-2026-tournament', null);

    expect(result).toMatchObject({ category: 'GAME', externalEventId: 'ncaab-2026-tournament' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.state]) : []).toEqual([
      ['401900101', ProviderGameState.FINAL],
      ['401900102', ProviderGameState.IN_PROGRESS],
      ['401900103', ProviderGameState.SCHEDULED],
    ]);
  });

  it('gives a women\'s tournament\'s game scores from the women\'s bracket', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('ncaaw-2025-tournament', null);

    expect(result).toMatchObject({ category: 'GAME', externalEventId: 'ncaaw-2025-tournament' });
    expect(result.category === 'GAME' ? result.games.map((game) => game.providerGameId) : []).toEqual(['401856700', '401856710', '401856711', '401856772']);
    expect(requestLine(harness.api)).toEqual(['/ncaaw/v1/bracket?season=2025&per_page=100']);
  });

  it('reads every page of a tournament\'s bracket', async () => {
    const [template] = bracketIn('bracket-2026-partial.json');
    const many = Array.from({ length: 101 }, (_, index) => ({ ...template, game_id: 600000 + index }));
    const harness = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('ncaab-2026-tournament', null);

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(requestLine(harness.api)).toEqual([
      '/ncaab/v1/bracket?season=2026&per_page=100',
      '/ncaab/v1/bracket?season=2026&per_page=100&cursor=100',
    ]);
  });
});

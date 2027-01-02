import { Credential } from '../../../../packages/core-api/src/core/config';
import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { mappedSeasonTypes } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's NHL reads against a fake BALLDONTLIE that checks every request it sends, and
 * every reply it is given, against the vendor's published NHL document (see
 * balldontlie-fake-api.ts). The replies are the fixtures in tests/fixtures/balldontlie/nhl.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 10);

const gameRow = z.looseObject({ id: z.number(), season: z.number(), postseason: z.boolean() });
const gamesIn = (file: string) => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture('nhl', file)).data;
const games = [...gamesIn('games-2024-postseason.json'), ...gamesIn('games-2025-postseason-partial.json')];
const teamRows = z.object({ data: z.array(z.looseObject({ id: z.number() })) }).parse(readBalldontlieFixture('nhl', 'teams.json')).data;

/** Games as the vendor filters them: by season, and by postseason when asked. */
const gamesRoute: FakeRoute = pagedRoute(games, (row, query) => {
  const seasons = query.getAll('seasons').map(Number);
  const postseason = query.get('postseason');
  return (seasons.length === 0 || seasons.includes(row.season)) && (postseason === null || String(row.postseason) === postseason);
});

const defaultRoutes: Record<string, FakeRoute> = {
  '/nhl/v1/games': gamesRoute,
  '/nhl/v1/teams': pagedRoute(teamRows),
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes, now = NOW): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: 'nhl', apiKey: API_KEY, routes });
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

const requestLine = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);

describe('BalldontlieAdapter (NHL)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
  });

  describe('getUpcomingEvents', () => {
    it('lists a Season\'s postseason as one slate under its provider season id, and no event per round of it', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.HOCKEY, undefined, { providerLeague: balldontlieLeague('nhl'), seasonTypes: mappedSeasonTypes('nhl'), providerSeasonId: '2024' })).rows;

      expect(events.map((event) => [event.externalId, event.name, event.startDate.toISOString()])).toEqual([['2024', undefined, '2025-04-19T23:00:00.000Z']]);
      expect(requestLine(harness.api)).toEqual(['/nhl/v1/games?seasons=2024&postseason=true&per_page=100']);
    });

    it('refuses a schedule read that names no Season, rather than working one out from a date range or the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.HOCKEY, { from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeague: balldontlieLeague('nhl'), seasonTypes: mappedSeasonTypes('nhl') })).rejects.toThrow('by Season');
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says', async () => {
      const harness = setup(defaultRoutes, Date.UTC(2026, 4, 1));
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.HOCKEY, undefined, { providerLeague: balldontlieLeague('nhl'), seasonTypes: mappedSeasonTypes('nhl'), providerSeasonId: '2025' })).rows;

      expect(events.map((event) => event.externalId)).toEqual(['2025']);
      expect(requestLine(harness.api).map((line) => /seasons=(\d+)/.exec(line)?.[1])).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a finished postseason with its sixteen teams, by the feed\'s raw ids, from its games alone', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2024', feedScope('nhl', '2024'));

      expect(detail).toMatchObject({ externalId: '2024', sport: Sport.HOCKEY });
      expect(detail?.participants).toHaveLength(16);
      expect(detail?.participants[0]).toMatchObject({ externalId: '1', name: 'Washington Capitals', abbreviation: 'WSH' });
      expect(requestLine(harness.api)).toEqual(['/nhl/v1/games?seasons=2024&postseason=true&per_page=100']);
    });

    it('gives each series as a game and no bracket or seed of its own: the Season\'s seats are the bracket, and a root admin sets its seeds', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2024', feedScope('nhl', '2024'));

      expect(detail?.games).toHaveLength(15);
      expect(detail?.participants.every((participant) => participant.seed === undefined)).toBe(true);
    });

    it('gives a postseason under way with the teams its games have so far', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('2025', feedScope('nhl', '2025'))).resolves.toMatchObject({ externalId: '2025' });
    });

    it('gives nothing for a postseason the vendor has no games in yet', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('2026', feedScope('nhl', '2026'))).resolves.toBeNull();
    });
  });

  it('lists every team the feed lists as a hockey participant, reading every page, a team in no conference included, since a Season row is decided by its games', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = (await harness.adapter.getLeagueParticipants(Sport.HOCKEY, { providerLeague: balldontlieLeague('nhl'), providerSeasonId: '2025' })).rows;

    expect(teams).toHaveLength(17);
    expect(teams.map((team) => team.externalId)).toContain('45');
    expect(teams[0]).toMatchObject({ externalId: '1', name: 'Washington Capitals', sport: Sport.HOCKEY });
    expect(requestLine(harness.api)).toEqual(['/nhl/v1/teams?per_page=100']);
  });

  it('gives every game of a postseason in the GAME category, leaving out a game in an unknown state', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2025', feedScope('nhl', '2025'));

    expect(result).toMatchObject({ category: 'GAME' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.homeTeamExternalId, game.state, game.homeScore, game.awayScore]) : []).toEqual([
      ['2025030111', '3', ProviderGameState.FINAL, 3, 2],
      ['2025030121', '11', ProviderGameState.IN_PROGRESS, 1, 1],
      ['2025030131', '15', ProviderGameState.SCHEDULED, null, null],
    ]);
  });

  it('keeps only the asked season\'s playoff games even when the vendor ignores the season and postseason filters', async () => {
    const regularSeason = { ...games[0], id: 2024020001, postseason: false };
    const harness = setup({ ...defaultRoutes, '/nhl/v1/games': pagedRoute([...games, regularSeason]) });
    restore = harness.restore;

    const detail = await harness.adapter.getEventDetails('2025', feedScope('nhl', '2025'));
    const result = await harness.adapter.getLiveScores('2025', feedScope('nhl', '2025'));

    expect(detail).toMatchObject({ externalId: '2025', startDate: new Date('2026-04-18T23:00:00Z') });
    expect(detail?.participants).toHaveLength(8);
    expect(result.category === 'GAME' ? result.games.map((game) => game.providerGameId) : []).toEqual(['2025030111', '2025030121', '2025030131']);
  });

  it('reads every page of a postseason\'s games, so the writer counts every game of each series', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2024', feedScope('nhl', '2024'));

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(86);
    expect(harness.api.requests).toHaveLength(1);
    const many = Array.from({ length: 101 }, (_, index) => ({ ...games[0], id: 500000 + index }));
    const paged = setup({ ...defaultRoutes, '/nhl/v1/games': pagedRoute(many) });
    restore = () => { harness.restore(); paged.restore(); };
    const pagedResult = await paged.adapter.getLiveScores('2024', feedScope('nhl', '2024'));
    expect(pagedResult.category === 'GAME' ? pagedResult.games : []).toHaveLength(101);
    expect(paged.api.requests).toHaveLength(2);
  });
});

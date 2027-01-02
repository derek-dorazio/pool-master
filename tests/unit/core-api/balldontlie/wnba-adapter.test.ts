import { Credential } from '../../../../packages/core-api/src/core/config';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { mappedSeasonTypes, post } from '../../../support/provider-places';
import { timed } from '../../../support/timed-starts';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's WNBA playoffs reads against a fake BALLDONTLIE that checks every request it
 * sends, and every reply it is given, against the vendor's published WNBA document (see
 * balldontlie-fake-api.ts). The replies are the fixtures in tests/fixtures/balldontlie/wnba: the
 * 2025 season's games around its playoffs, Las Vegas champion, and the 2026 playoffs under way.
 * The basketball lists also read the NCAA tournaments and the NBA, served empty here.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 12);

const gameRow = z.looseObject({ id: z.number(), season: z.number() });
const gamesIn = (file: string) => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture('wnba', file)).data;
const games = [...gamesIn('games-2025.json'), ...gamesIn('games-2026-partial.json')];

/** Games as the vendor filters them: by season. */
const gamesRoute: FakeRoute = pagedRoute(games, (row, query) => {
  const seasons = query.getAll('seasons[]').map(Number);
  return seasons.length === 0 || seasons.includes(row.season);
});

const emptyPage: FakeRoute = () => ({ body: { data: [], meta: { per_page: 100 } } });
const emptyTeams: FakeRoute = () => ({ body: { data: [] } });

const defaultRoutes: Record<string, FakeRoute> = {
  '/wnba/v1/games': gamesRoute,
  '/wnba/v1/teams': () => ({ body: readBalldontlieFixture('wnba', 'teams.json') }),
  '/wnba/v1/standings': ({ query }) => ({ body: query.get('season') === '2025' ? readBalldontlieFixture('wnba', 'standings-2025.json') : { data: [] } }),
  '/nba/v1/games': emptyPage,
  '/nba/v1/teams': emptyTeams,
  '/ncaab/v1/bracket': emptyPage,
  '/ncaab/v1/teams': emptyTeams,
  '/ncaaw/v1/bracket': emptyPage,
  '/ncaaw/v1/teams': emptyTeams,
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes, now = NOW, logger?: FastifyBaseLogger): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: ['wnba', 'nba', 'ncaab', 'ncaaw'], apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let clock = now;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
    now: () => new Date(clock),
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

/** The WNBA requests sent, leaving out the NCAA and NBA reads the basketball lists also make. */
const requestLine = (api: FakeBalldontlie) => api.requests
  .filter((request) => request.path.startsWith('/wnba/'))
  .map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);
const seasonsRead = (api: FakeBalldontlie) => requestLine(api).map((line) => /seasons\[\]=(\d+)/.exec(line)?.[1]);

describe('BalldontlieAdapter (WNBA playoffs)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  describe('getUpcomingEvents', () => {
    it('lists a Season\'s playoffs as one slate under its provider season id, leaving out regular season games', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('wnba'), seasonTypes: mappedSeasonTypes('wnba'), providerSeasonId: '2026' })).rows;

      expect(events.map((event) => [event.externalId, event.name, event.startDate.toISOString()])).toEqual([['2026', undefined, '2026-09-13T19:00:00.000Z']]);
      expect(requestLine(harness.api)).toEqual(['/wnba/v1/games?seasons[]=2026&per_page=100']);
    });

    it('refuses a schedule read that names no Season, rather than working one out from a date range or the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, { from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeague: balldontlieLeague('wnba'), seasonTypes: mappedSeasonTypes('wnba') })).rejects.toThrow('by Season');
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says', async () => {
      const harness = setup(defaultRoutes, Date.UTC(2026, 3, 1));
      restore = harness.restore;

      await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('wnba'), seasonTypes: mappedSeasonTypes('wnba'), providerSeasonId: '2025' });

      expect(seasonsRead(harness.api)).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a finished playoffs with its eight teams, by the feed\'s raw ids, and none of the regular season\'s, reading no standings', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('wnba', '2025'));

      expect(detail).toMatchObject({ externalId: '2025', sport: Sport.BASKETBALL });
      expect(detail?.participants).toHaveLength(8);
      expect(detail?.participants.map((team) => team.externalId)).not.toContain('3');
      expect(detail?.participants[0]).toMatchObject({ externalId: '8', name: 'Minnesota Lynx', abbreviation: 'MIN' });
      expect(requestLine(harness.api)).toEqual(['/wnba/v1/games?seasons[]=2025&per_page=100']);
    });

    it('gives the field with no seed, since a team\'s seed is its Season seat\'s, and each series as a game, Game 1\'s home team at home and each later game at its own start, with no bracket of its own', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('wnba', '2025'));

      const team = (id: number) => String(id);
      expect(detail?.participants.every((participant) => participant.seed === undefined)).toBe(true);
      expect(detail).not.toHaveProperty('rounds');
      expect(detail?.games).toHaveLength(7);
      // Las Vegas hosted Game 1 of the Finals; the slate finds the series' match by its two teams: the postseason, with no round (#3214).
      expect(detail?.games?.filter((game) => game.teams !== null && game.teams.homeExternalId === team(7) && game.teams.awayExternalId === team(10))).toEqual([
        {
          games: [
            { providerGameId: '4252021', gameNumber: 1 },
            // Each later game carries its own start, its Game's kickoff (#2773); Game 1's is the series'.
            { providerGameId: '4252022', gameNumber: 2, startsAt: timed(new Date('2025-10-05T23:30:00.000Z')) },
            { providerGameId: '4252023', gameNumber: 3, startsAt: timed(new Date('2025-10-07T23:30:00.000Z')) },
            { providerGameId: '4252024', gameNumber: 4, startsAt: timed(new Date('2025-10-09T23:30:00.000Z')) },
          ],
          slotPlace: post(), teams: { homeExternalId: team(7), awayExternalId: team(10) }, scheduledAt: timed(new Date('2025-10-03T23:30:00.000Z')),
        },
      ]);
    });
  });

  describe('getPlayoffSeeds', () => {
    it('gives each team the playoff seed the feed\'s standings send for the season, by its feed id, for a root admin to load into the Season\'s seats', async () => {
      const harness = setup();
      restore = harness.restore;

      const seeds = await harness.adapter.getPlayoffSeeds(Sport.BASKETBALL, { providerLeague: balldontlieLeague('wnba'), providerSeasonId: '2025' });

      // Minnesota 1, Las Vegas 2, Atlanta 3, Phoenix 4, New York 5, Indiana 6, Seattle 7, Golden State 8.
      expect(new Map(seeds.map((seed) => [seed.externalId, seed.seed]))).toEqual(new Map([
        ['8', 1], ['7', 2], ['1', 3], ['10', 4], ['9', 5], ['5', 6], ['11', 7], ['18', 8],
      ]));
      expect(requestLine(harness.api)).toEqual(['/wnba/v1/standings?season=2025']);
    });

    it('refuses as the provider league\'s refusal when the plan does not include the standings, and fails on any other standings failure, so an outage shows', async () => {
      const refused = setup({ ...defaultRoutes, '/wnba/v1/standings': () => ({ status: 401, body: { error: 'Unauthorized' } }) });
      restore = refused.restore;
      await expect(refused.adapter.getPlayoffSeeds(Sport.BASKETBALL, { providerLeague: balldontlieLeague('wnba'), providerSeasonId: '2025' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
      refused.restore();

      const failing = setup({ ...defaultRoutes, '/wnba/v1/standings': () => ({ status: 400, body: { error: 'Bad request' } }) });
      restore = failing.restore;
      await expect(failing.adapter.getPlayoffSeeds(Sport.BASKETBALL, { providerLeague: balldontlieLeague('wnba'), providerSeasonId: '2025' })).rejects.toThrow('/wnba/v1/standings');
    });

    it('gives none for a league whose feed sends no seeds, and refuses a code no enabled league of the sport has, reading nothing', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getPlayoffSeeds(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2025' })).resolves.toEqual([]);
      await expect(harness.adapter.getPlayoffSeeds(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2025' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
      expect(harness.api.requests).toEqual([]);
    });
  });

  describe('getEventDetails for an unplayed season', () => {
    it('gives nothing for a season with no playoff game yet, however many regular season games it has', async () => {
      const harness = setup({ ...defaultRoutes, '/wnba/v1/games': pagedRoute(games.filter((game) => game['postseason'] === false)) });
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('2026', feedScope('wnba', '2026'))).resolves.toBeNull();
    });
  });

  it('lists every team the feed lists among basketball\'s participants, a folded franchise in no conference included, since a Season row is decided by its games', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = (await harness.adapter.getLeagueParticipants(Sport.BASKETBALL, { providerLeague: balldontlieLeague('wnba'), providerSeasonId: '2025' })).rows;

    expect(teams).toHaveLength(10);
    expect(teams.map((team) => team.externalId)).toContain('20');
    expect(teams[0]).toMatchObject({ externalId: '8', name: 'Minnesota Lynx', sport: Sport.BASKETBALL });
    expect(requestLine(harness.api)).toEqual(['/wnba/v1/teams?']);
  });

  it('gives every playoff game in the GAME category, holding back a score before tip-off and leaving out a game in an unknown state', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2026', feedScope('wnba', '2026'));

    expect(result).toMatchObject({ category: 'GAME' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.homeTeamExternalId, game.state, game.homeScore, game.awayScore]) : []).toEqual([
      ['4262001', '8', ProviderGameState.FINAL, 91, 80],
      ['4262002', '7', ProviderGameState.IN_PROGRESS, 44, 40],
      ['4262003', '1', ProviderGameState.SCHEDULED, null, null],
    ]);
  });

  it('reads every page of a season\'s games, so the writer counts every game of each series', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ ...gamesIn('games-2026-partial.json')[1], id: 700000 + index }));
    const harness = setup({ ...defaultRoutes, '/wnba/v1/games': pagedRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2026', feedScope('wnba', '2026'));

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(harness.api.requests).toHaveLength(2);
  });
});

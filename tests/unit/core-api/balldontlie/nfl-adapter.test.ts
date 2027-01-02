import { Credential } from '../../../../packages/core-api/src/core/config';
import { z } from 'zod';
import { EventGrouping, ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { post, reg, mappedSeasonTypes } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's NFL reads against a fake BALLDONTLIE that checks every request it sends, and
 * every reply it is given, against the vendor's published NFL document (see
 * balldontlie-fake-api.ts). The replies are the fixtures in tests/fixtures/balldontlie/nfl.
 * Football's lists read college football too (ncaaf-adapter.test.ts), which answers here with
 * no games and no teams, and these tests look only at the NFL's requests.
 */

const API_KEY = 'test-api-key';
const NOW = Date.UTC(2026, 10, 10);

const gameRow = z.looseObject({ id: z.number(), season: z.number(), week: z.number(), postseason: z.boolean() });
const gamesIn = (file: string) => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture('nfl', file)).data;
const games = [
  ...gamesIn('games-2026-week-12.json'),
  ...gamesIn('games-2025-postseason.json'),
  ...gamesIn('games-2026-postseason-partial.json'),
];

/** Games as the vendor filters them: by season, by week, and by season type (2 and 3 when none is sent). */
const gamesRoute: FakeRoute = pagedRoute(games, (row, query) => {
  const seasons = query.getAll('seasons[]').map(Number);
  const weeks = query.getAll('weeks[]').map(Number);
  const types = query.has('season_types[]') ? query.getAll('season_types[]').map(Number) : [2, 3];
  return (seasons.length === 0 || seasons.includes(row.season))
    && (weeks.length === 0 || weeks.includes(row.week))
    && types.includes(row.postseason ? 3 : 2);
});

const standingRow = z.looseObject({ season: z.number() });
const standings = z.object({ data: z.array(standingRow) }).parse(readBalldontlieFixture('nfl', 'standings.json')).data;

/** A season's standings, as the vendor answers `?season=`. */
const standingsRoute: FakeRoute = ({ query }) => ({ body: { data: standings.filter((row) => row.season === Number(query.get('season'))) } });

const defaultRoutes: Record<string, FakeRoute> = {
  '/nfl/v1/games': gamesRoute,
  '/nfl/v1/standings': standingsRoute,
  '/nfl/v1/teams': () => ({ body: readBalldontlieFixture('nfl', 'teams.json') }),
  '/nfl/v1/players/active': pagedRoute(z.object({ data: z.array(z.looseObject({ id: z.number() })) }).parse(readBalldontlieFixture('nfl', 'players-active.json')).data),
  '/ncaaf/v1/games': pagedRoute([]),
  '/ncaaf/v1/teams': () => ({ body: { data: [] } }),
};

function setup(routes: Record<string, FakeRoute> = defaultRoutes): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: ['nfl', 'ncaaf'], apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let now = NOW;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
    now: () => new Date(now),
    sleep: (ms) => { now += ms; return Promise.resolve(); },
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

const requestLine = (api: FakeBalldontlie) => api.requests.filter((request) => request.path.startsWith('/nfl/')).map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);

/** Week 12's feed scope: the NFL's 2026 Season and the week's slot code, a competition of an event per slot. */
const WEEK_12 = { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026', slotPlaces: [{ seasonSlotId: 'slot-REG:12', place: reg(12) }], eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [] };
/** The 2026 postseason's feed scope: its four slots' codes, a competition that is one event. */
const POSTSEASON = { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026', slotPlaces: [{ seasonSlotId: 'slot-POST:1', place: post(1) }, { seasonSlotId: 'slot-POST:2', place: post(2) }, { seasonSlotId: 'slot-POST:3', place: post(3) }, { seasonSlotId: 'slot-POST:5', place: post(5) }], eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [] };

describe('BalldontlieAdapter (NFL)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    jest.restoreAllMocks();
    restore?.();
  });

  describe('getUpcomingEvents', () => {
    it('lists a Season as one event under its provider season id, its postseason in it', async () => {
      const harness = setup();
      restore = harness.restore;

      const events = (await harness.adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2025' })).rows;

      expect(events.map((event) => [event.externalId, event.name])).toEqual([['2025', undefined]]);
      expect(requestLine(harness.api)).toEqual(['/nfl/v1/games?seasons[]=2025&season_types[]=2&season_types[]=3&per_page=100']);
    });

    it('refuses a schedule read that names no Season, rather than working one out from a date range or the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.FOOTBALL, { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') }, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl') })).rejects.toThrow('by Season');
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('reads only the provider season it is asked for, whatever the clock says', async () => {
      const harness = setup();
      restore = harness.restore;
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 1, 1));
      const adapter = new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, now: () => new Date(), apiKey: new Credential(API_KEY) });

      await adapter.getUpcomingEvents(Sport.FOOTBALL, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl'), providerSeasonId: '2026' });

      expect(requestLine(harness.api).map((line) => /seasons\[\]=(\d+)/.exec(line)?.[1])).toEqual(['2026']);
    });

    it('throws an unknown-league error, reading nothing, when the NFL\'s code is asked for under another sport', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getUpcomingEvents(Sport.TENNIS, undefined, { providerLeague: balldontlieLeague('nfl'), seasonTypes: mappedSeasonTypes('nfl') })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
      expect(harness.api.requests).toEqual([]);
    });
  });

  describe('getEventDetails', () => {
    it('reads nothing for a week by an old week id: a week is read by its slot\'s code', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('nfl-2026-week-12', null)).resolves.toBeNull();
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('reads nothing for the postseason by its old id: it is read by its slots\' codes', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('nfl-2026-postseason', null)).resolves.toBeNull();
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('gives a postseason read by its slots\' codes the teams its games have so far as its field, reading no standings (a team on a bye joins from its Season seat), each game with its slot code and no counted round, no round count of its own (its slots are its rounds), and no bracket: the bracket is the Season\'s seats', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('postseason-event', POSTSEASON);

      expect(detail).toMatchObject({ externalId: 'postseason-event' });
      expect(detail?.participants.every((team) => team.seed === undefined)).toBe(true);
      expect(detail?.games?.map((game) => [game.games[0]?.providerGameId, game.slotPlace])).toEqual([['403601', post(1)], ['403602', post(1)], ['403603', post(2)]]);
      expect(requestLine(harness.api)).toEqual([
        '/nfl/v1/games?seasons[]=2026&season_types[]=2&season_types[]=3&per_page=100',
        '/nfl/v1/teams?',
      ]);
    });

    it.each([['a week', WEEK_12], ['a postseason', POSTSEASON]])('answers a game of %s the vendor sends without an id as unread under its two teams, beside the games that read', async (_kind, scope) => {
      const own = games.filter((row) => row.season === 2026 && (scope === WEEK_12 ? row.week === 12 && !row.postseason : row.postseason));
      const broken = games.map((row) => (row === own[0] ? { ...row, id: undefined } : row));
      const harness = setup({ ...defaultRoutes, '/nfl/v1/games': ({ query }) => ({ body: { data: broken.filter((row) => query.getAll('seasons[]').map(Number).includes(row.season)), meta: { per_page: 100 } } }) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('event', scope);
      const scores = await harness.adapter.getLiveScores('event', scope);

      expect(detail?.unreadGames.map((game) => [game.failedRow.externalId, game.teams])).toEqual([[undefined, { homeExternalId: expect.any(String) as unknown, awayExternalId: expect.any(String) as unknown }]]);
      expect(detail?.games).toHaveLength(own.length - 1);
      expect(scores).toMatchObject({ unreadGames: [{ teams: detail?.unreadGames[0].teams }] });
    });

    it('keeps a postseason\'s teams when one of the vendor\'s team rows does not read beyond its id', async () => {
      const teams = z.object({ data: z.array(z.looseObject({ id: z.number() })) }).parse(readBalldontlieFixture('nfl', 'teams.json')).data;
      const whole = setup();
      const asSent = await whole.adapter.getEventDetails('postseason-event', POSTSEASON);
      whole.restore();
      const harness = setup({ ...defaultRoutes, '/nfl/v1/teams': () => ({ body: { data: teams.map((team) => ({ ...team, full_name: undefined })) } }) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('postseason-event', POSTSEASON);

      expect(detail?.participants).toEqual(asSent?.participants);
      expect(detail?.participants).not.toHaveLength(0);
    });

    it('leaves an all-star game\'s sides out of a postseason\'s field and games, and gives no bracket', async () => {
      const [first] = gamesIn('games-2026-postseason-partial.json');
      const allStar = { ...first, id: 403699, week: 4, date: '2027-02-01T20:00:00.000Z', status_state: 'scheduled', home_team: { id: 901, conference: 'AFC', full_name: 'AFC' }, visitor_team: { id: 902, conference: 'NFC', full_name: 'NFC' } };
      const withAllStar = pagedRoute([...games, allStar], (row, query) => query.getAll('seasons[]').map(Number).includes(row.season) && row.postseason);
      const harness = setup({ ...defaultRoutes, '/nfl/v1/games': withAllStar });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('postseason-event', { ...POSTSEASON, slotPlaces: [...POSTSEASON.slotPlaces, { seasonSlotId: 'slot-POST:4', place: post(4) }] });

      expect(detail?.participants).toHaveLength(5);
      expect(detail?.participants.map((team) => team.externalId)).not.toContain('901');
      expect(detail?.games?.map((game) => game.games[0]?.providerGameId)).toEqual(['403601', '403602', '403603']);
    });

    it('gives a Divisional game listed before any Wild Card game has both teams its own POST:2 code, never the first round counted from the weeks played', async () => {
      const divisionalOnly = pagedRoute(games.filter((row) => row.postseason && row.week === 2), (row, query) => query.getAll('seasons[]').map(Number).includes(row.season));
      const harness = setup({ ...defaultRoutes, '/nfl/v1/games': divisionalOnly });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('postseason-event', POSTSEASON);

      expect(detail?.games?.map((game) => [game.games[0]?.providerGameId, game.slotPlace])).toEqual([['403603', post(2)]]);
    });

    it('gives nothing for a scope the vendor has no games in yet', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('nfl-2027-week-1', null)).resolves.toBeNull();
    });
  });

  it('lists every NFL team as a participant', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = (await harness.adapter.getLeagueParticipants(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2025' })).rows;

    expect(teams).toHaveLength(14);
    expect(teams[0]).toMatchObject({ externalId: '17', name: 'Kansas City Chiefs', sport: Sport.FOOTBALL });
    expect(requestLine(harness.api)).toEqual(['/nfl/v1/teams?']);
  });

  it('lists the teams of the one league its code names, with each team\'s conference, for the Season\'s team list, and refuses a code it does not read or a plan that refuses the teams', async () => {
    const harness = setup();
    restore = harness.restore;

    const teams = (await harness.adapter.getLeagueParticipants(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2025' })).rows;

    expect(teams).toHaveLength(14);
    expect(teams[0]).toMatchObject({ externalId: '17', name: 'Kansas City Chiefs', conference: { providerCode: 'AFC' } });
    expect(requestLine(harness.api)).toEqual(['/nfl/v1/teams?']);
    await expect(harness.adapter.getLeagueParticipants(Sport.FOOTBALL, { providerLeague: balldontlieLeague('cfl'), providerSeasonId: '2025' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);

    const refused = setup({ ...defaultRoutes, '/nfl/v1/teams': () => ({ status: 401, body: { error: 'Unauthorized' } }) });
    restore = () => { harness.restore(); refused.restore(); };
    await expect(refused.adapter.getLeagueParticipants(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2025' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });

  it('gives the season\'s playoff seeds from its standings, by feed id, only when asked, and refuses a code it does not read or a plan that refuses the standings', async () => {
    const harness = setup();
    restore = harness.restore;

    const seeds = await harness.adapter.getPlayoffSeeds(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' });

    expect(seeds).toHaveLength(15);
    expect(seeds.slice(0, 2)).toEqual([{ externalId: '17', seed: 1, groupValue: null }, { externalId: '3', seed: 2, groupValue: null }]);
    expect(requestLine(harness.api)).toEqual(['/nfl/v1/standings?season=2026']);
    await expect(harness.adapter.getPlayoffSeeds(Sport.FOOTBALL, { providerLeague: balldontlieLeague('cfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);

    const refused = setup({ ...defaultRoutes, '/nfl/v1/standings': () => ({ status: 401, body: { error: 'Unauthorized' } }) });
    restore = () => { harness.restore(); refused.restore(); };
    await expect(refused.adapter.getPlayoffSeeds(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });

  describe('a week read by its Season slot\'s code (#2182)', () => {
    it('gives the week\'s teams and games from the season\'s games whose code its slot names, under the id it was asked by', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2026', WEEK_12);

      expect(detail).toMatchObject({ externalId: '2026', sport: Sport.FOOTBALL });
      expect(detail?.participants.map((team) => team.externalId)).toEqual(['25', '27', '9', '4', '17', '3', '31', '30']);
      expect(requestLine(harness.api)).toEqual(['/nfl/v1/games?seasons[]=2026&season_types[]=2&season_types[]=3&per_page=100']);
    });

    it('gives the week\'s game scores in the GAME category, and none of another week\'s', async () => {
      const harness = setup();
      restore = harness.restore;

      const result = await harness.adapter.getLiveScores('2026', WEEK_12);
      const none = await harness.adapter.getLiveScores('2026', { ...WEEK_12, slotPlaces: [{ seasonSlotId: 'slot-REG:13', place: reg(13) }] });

      expect(result.category === 'GAME' ? result.games.map((game) => game.providerGameId) : []).toEqual(['401201', '401202', '401203']);
      expect(none.category === 'GAME' ? none.games : null).toEqual([]);
    });
  });

  it('gives a week\'s game scores in the GAME category, each with its state', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('week-12-event', WEEK_12);

    expect(result).toMatchObject({ category: 'GAME' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.state]) : []).toEqual([
      ['401201', ProviderGameState.FINAL],
      ['401202', ProviderGameState.IN_PROGRESS],
      ['401203', ProviderGameState.SCHEDULED],
    ]);
  });

  it('reads every page of a season\'s games for a week asked by its slot\'s code', async () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ ...games[0], id: 500000 + index }));
    const harness = setup({ ...defaultRoutes, '/nfl/v1/games': pagedRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('week-12-event', WEEK_12);

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(harness.api.requests).toHaveLength(2);
  });

  it('reads the NFL roster as every active player, each with their team\'s feed id and name and their position code, and none for a player on no team', async () => {
    const harness = setup();
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' });

    expect(roster).toHaveLength(7);
    expect(roster[0]).toEqual({ externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' });
    expect(roster.find((player) => player.name === 'Free Agent')).toMatchObject({ teamExternalId: null, teamName: null, positionCode: 'WR' });
    expect(requestLine(harness.api)).toEqual(['/nfl/v1/players/active?per_page=100']);
  });

  it('reads every page of the active players', async () => {
    const player = { id: 1, first_name: 'Pat', last_name: 'One', position_abbreviation: 'QB', team: { id: 17 } };
    const many = Array.from({ length: 101 }, (_, index) => ({ ...player, id: 1000 + index }));
    const harness = setup({ ...defaultRoutes, '/nfl/v1/players/active': pagedRoute(many) });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' })).resolves.toMatchObject({ rows: { length: 101 }, failedRows: [] });
    expect(requestLine(harness.api)).toHaveLength(2);
  });

  it('reads no roster for a league whose roster it does not read, and refuses a league code it does not read', async () => {
    const harness = setup();
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.GOLF, { providerLeague: balldontlieLeague('pga'), providerSeasonId: '2026' })).resolves.toEqual({ rows: [], failedRows: [] });
    await expect(harness.adapter.getRoster(Sport.FOOTBALL, { providerLeague: balldontlieLeague('cfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(harness.api.requests).toHaveLength(0);
  });

  it('says the plan refuses the league when the active players read is refused', async () => {
    const harness = setup({ ...defaultRoutes, '/nfl/v1/players/active': () => ({ status: 401, body: { error: 'Unauthorized' } }) });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });
});

import { allReadSlate } from '../../../support/feed-rows';
import { Credential } from '../../../../packages/core-api/src/core/config';
import { StartPrecision } from '@poolmaster/shared/domain';
import { z } from 'zod';
import { ProviderEventIdKind, ProviderGameState, ProviderSeasonType, SlotProviderMatchType, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { ncaaFullBracket } from '../../../support/ncaa-full-bracket';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { mappedSeasonTypes, post } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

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

const gameRow = z.looseObject({ date: z.string() });
type GameRow = z.infer<typeof gameRow>;
const gamesIn = (file: string, league = 'ncaab') => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture(league, file)).data;
const tournamentDay = gamesIn('games-tournament-day-2027.json');

const conferenceDays = gamesIn('games-conference-tournament-2026.json');

/** The games list of the days asked for (`dates[]`, or from `start_date` to `end_date`), on one page. */
function gamesRoute(rows: readonly GameRow[]): FakeRoute {
  return ({ query }) => {
    const days = new Set(query.getAll('dates[]'));
    const [from, to] = [query.get('start_date'), query.get('end_date')];
    const asked = (day: string) => days.has(day) || (from !== null && to !== null && day >= from && day <= to);
    return { body: { data: rows.filter((row) => asked(row.date.slice(0, 10))), meta: { per_page: Number(query.get('per_page') ?? '25') } } };
  };
}

const defaultRoutes: Record<string, FakeRoute> = {
  '/ncaab/v1/bracket': bracketRoute(brackets),
  '/ncaab/v1/games': gamesRoute([...conferenceDays, ...tournamentDay]),
  '/ncaaw/v1/games': gamesRoute([]),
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

/** The NCAA requests sent, leaving out the NBA and WNBA reads the basketball lists also make. */
const requestLine = (api: FakeBalldontlie) => api.requests.filter((request) => request.path.startsWith('/ncaa')).map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);
const seasonsRead = (api: FakeBalldontlie, league: string) => requestLine(api).filter((line) => line.startsWith(`/${league}/`)).map((line) => /season=(\d+)/.exec(line)?.[1]);

describe('BalldontlieAdapter (NCAA basketball tournaments)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  describe('getUpcomingEvents', () => {
    it('refuses a schedule read that names no Season, rather than working one out from a date range or the clock', async () => {
      const harness = setup();
      restore = harness.restore;

      const range = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') };
      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeague: balldontlieLeague('ncaab'), seasonTypes: mappedSeasonTypes('ncaab') })).rejects.toThrow('by Season');
      await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, range, { providerLeague: balldontlieLeague('ncaaw'), seasonTypes: mappedSeasonTypes('ncaaw') })).rejects.toThrow('by Season');
      expect(requestLine(harness.api)).toEqual([]);
    });

    it('lists each league\'s tournament of the Season it is asked for as one slate under the provider season id, men\'s and women\'s apart, whatever the clock says', async () => {
      const harness = setup(defaultRoutes, Date.UTC(2026, 9, 31));
      restore = harness.restore;

      const events = [
        ...(await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('ncaab'), seasonTypes: mappedSeasonTypes('ncaab'), providerSeasonId: '2025' })).rows,
        ...(await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('ncaaw'), seasonTypes: mappedSeasonTypes('ncaaw'), providerSeasonId: '2025' })).rows,
      ];

      expect(events.map((event) => [event.externalId, event.idKind, event.name])).toEqual([
        ['2025', ProviderEventIdKind.SEASON_SLATE, undefined],
        ['2025', ProviderEventIdKind.SEASON_SLATE, undefined],
      ]);
      expect(seasonsRead(harness.api, 'ncaab')).toEqual(['2025']);
      expect(seasonsRead(harness.api, 'ncaaw')).toEqual(['2025']);
    });
  });

  describe('getEventDetails', () => {
    it('gives a tournament with every team its bracket has decided so far, each with its seed, the First Four\'s teams among them, and the First Four as its first round', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('ncaab', '2025'));

      expect(detail).toMatchObject({ externalId: '2025', sport: Sport.BASKETBALL });
      expect(detail?.participants).toHaveLength(7);
      expect(detail?.participants.map((team) => team.name)).toContain('Texas Longhorns');
      expect(detail?.participants.find((team) => team.name === 'Duke Blue Devils')?.seed).toBe(1);
      expect(requestLine(harness.api)).toEqual(['/ncaab/v1/bracket?season=2025&per_page=100']);
    });

    it('gives a women\'s tournament from the women\'s bracket, its teams under the women\'s ids', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('ncaaw', '2025'));

      expect(detail).toMatchObject({ externalId: '2025', idKind: ProviderEventIdKind.SEASON_SLATE });
      expect(detail?.participants).toHaveLength(7);
      expect(detail?.participants.map((team) => team.externalId)).toEqual(['2390', '2569', '41', '2636', '150', '2655', '2579']);
      expect(requestLine(harness.api)).toEqual(['/ncaaw/v1/bracket?season=2025&per_page=100']);
    });

    it('gives a men\'s tournament before the First Four every team, the First Four\'s among them, and its games, but no bracket: the bracket is its Season seats\'', async () => {
      const harness = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute(bracketRow.array().parse(ncaaFullBracket())) });
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('ncaab', '2025'));

      // Two First Four games in this bracket: 62 teams placed straight into the round of 64, and 4 who play in.
      expect(detail?.participants).toHaveLength(66);
      expect(detail?.games?.filter((game) => game.teams !== null)).toHaveLength(32);
      // Each later round's game the bracket lists before its teams are decided comes with none (#3252), for its kickoff.
      expect(detail?.games?.filter((game) => game.teams === null).map((game) => game.slotPlace)).toEqual([post(3), post(4), post(5), post(6), post(7)]);
    });

    it('gives a women\'s tournament its games and no bracket, as the men\'s', async () => {
      const harness = setup();
      restore = harness.restore;

      const detail = await harness.adapter.getEventDetails('2025', feedScope('ncaaw', '2025'));

      expect(detail?.games?.every((game) => game.slotPlace?.matchType === SlotProviderMatchType.SEASON_PLACE && game.slotPlace.seasonType === ProviderSeasonType.POSTSEASON)).toBe(true);
    });

    it('gives nothing for a season whose bracket the vendor has not published', async () => {
      const harness = setup();
      restore = harness.restore;

      await expect(harness.adapter.getEventDetails('2027', feedScope('ncaab', '2027'))).resolves.toBeNull();
    });
  });

  it('lists every Division I team in both leagues as a participant, a school\'s men\'s and women\'s teams apart', async () => {
    const harness = setup();
    restore = harness.restore;

    const season = { providerSeasonId: '2026' };
    const teams = [
      ...(await harness.adapter.getLeagueParticipants(Sport.BASKETBALL, { providerLeague: balldontlieLeague('ncaab'), ...season })).rows,
      ...(await harness.adapter.getLeagueParticipants(Sport.BASKETBALL, { providerLeague: balldontlieLeague('ncaaw'), ...season })).rows,
    ];

    expect(teams.map((team) => [team.externalId, team.name])).toEqual([
      ['150', 'Duke Blue Devils'],
      ['57', 'Florida Gators'],
      ['2561', 'Siena Saints'],
      ['41', 'UConn Huskies'],
      ['150', 'Duke Blue Devils'],
    ]);
    expect([...requestLine(harness.api)].sort()).toEqual(['/ncaab/v1/teams?', '/ncaaw/v1/teams?']);
  });

  it('gives a tournament\'s game scores in the GAME category', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2026', feedScope('ncaab', '2026'));

    expect(result).toMatchObject({ category: 'GAME' });
    expect(result.category === 'GAME' ? result.games.map((game) => [game.providerGameId, game.state]) : []).toEqual([
      ['401900101', ProviderGameState.FINAL],
      ['401900102', ProviderGameState.IN_PROGRESS],
      ['401900103', ProviderGameState.SCHEDULED],
    ]);
  });

  it('takes a bracket game the day\'s games list also holds from that list, with the halves it says are over, and leaves out a list game the bracket does not hold', async () => {
    const harness = setup(defaultRoutes, Date.UTC(2027, 2, 18, 20));
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2026', feedScope('ncaab', '2026'));

    const games = result.category === 'GAME' ? result.games : [];
    expect(games.map((game) => [game.providerGameId, game.state, game.homeScore, game.awayScore, game.periodScores])).toEqual([
      ['401900101', ProviderGameState.FINAL, 81, 58, [
        { kind: 'REGULAR', periodNumber: 1, home: 38, away: 30 },
        { kind: 'REGULAR', periodNumber: 2, home: 43, away: 28 },
      ]],
      // The second half is in play: only the first is over.
      ['401900102', ProviderGameState.IN_PROGRESS, 44, 47, [{ kind: 'REGULAR', periodNumber: 1, home: 33, away: 36 }]],
      // A game the day's list does not hold yet keeps the bracket's state, with no periods.
      ['401900103', ProviderGameState.SCHEDULED, null, null, undefined],
    ]);
    expect(requestLine(harness.api)).toContain('/ncaab/v1/games?dates[]=2027-03-17&dates[]=2027-03-18&dates[]=2027-03-19&per_page=100');
  });

  it('gives a women\'s tournament\'s game scores from the women\'s bracket', async () => {
    const harness = setup();
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2025', feedScope('ncaaw', '2025'));

    expect(result).toMatchObject({ category: 'GAME' });
    expect(result.category === 'GAME' ? result.games.map((game) => game.providerGameId) : []).toEqual(['401856700', '401856710', '401856711', '401856772']);
    expect([...requestLine(harness.api)].sort()).toEqual([
      '/ncaaw/v1/bracket?season=2025&per_page=100',
      '/ncaaw/v1/games?dates[]=2026-11-09&dates[]=2026-11-10&dates[]=2026-11-11&per_page=100',
    ]);
  });

  it('answers a bracket game whose games list row does not read as unread under its id, never on the bracket\'s word, and one the bracket itself sends with a nameless team as unread', async () => {
    const broken = tournamentDay.map((row) => (row['id'] === 401900102 ? { ...row, home_team: { name: 'No id' } } : row));
    const listed = setup({ ...defaultRoutes, '/ncaab/v1/games': gamesRoute(broken) }, Date.UTC(2027, 2, 18, 20));
    const fromList = await listed.adapter.getLiveScores('2026', feedScope('ncaab', '2026'));
    listed.restore();
    const [first, ...others] = bracketIn('bracket-2026-partial.json');
    const bracket = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute([{ ...first, home_team: { id: 57 } }, ...others]) });
    restore = bracket.restore;
    const detail = await bracket.adapter.getEventDetails('2026', feedScope('ncaab', '2026'));

    expect(fromList.category === 'GAME' ? [fromList.games.map((game) => game.providerGameId), fromList.unreadGames.map((game) => game.failedRow.externalId)] : null).toEqual([['401900101', '401900103'], ['401900102']]);
    expect(detail?.unreadGames.map((game) => game.failedRow.externalId)).toEqual([String(first['game_id'])]);
  });

  it.each([
    ['its two teams\' bracket game alone, when its teams read', { home_team: { id: 194 }, visitor_team: { id: 2628 } }, ['401900101', '401900103']],
    ['its two teams\' bracket game alone, when only its id is missing', { date: '2027-03-18T18:45:00.000Z' }, ['401900101', '401900103']],
    ['every bracket game the games list did not answer for, when neither id nor teams read', { home_team: undefined, visitor_team: undefined }, ['401900101']],
    ['no bracket game, when its teams are in none', { home_team: { id: 2306 }, visitor_team: { id: 99 } }, ['401900101', '401900102', '401900103']],
  ])('holds a games list row with no readable id against %s, never taking such a game\'s score from the bracket (#4602)', async (_case, sent, scored) => {
    const rows = tournamentDay.map(({ id, ...row }) => (id === 401900102 ? { ...row, date: row.date.replace('T', ' '), ...sent } : { ...row, id }));
    const harness = setup({ ...defaultRoutes, '/ncaab/v1/games': gamesRoute(rows) }, Date.UTC(2027, 2, 18, 20));
    restore = harness.restore;

    const scores = await harness.adapter.getLiveScores('2026', feedScope('ncaab', '2026'));

    expect(scores.category === 'GAME' ? [scores.games.map((game) => game.providerGameId), scores.unreadGames.map((game) => game.failedRow.externalId)] : null).toEqual([scored, scored.length === 3 ? [] : [undefined]]);
  });

  it('reads every page of a tournament\'s bracket', async () => {
    const [template] = bracketIn('bracket-2026-partial.json');
    const many = Array.from({ length: 101 }, (_, index) => ({ ...template, game_id: 600000 + index }));
    const harness = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute(many) });
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2026', feedScope('ncaab', '2026'));

    expect(result.category === 'GAME' ? result.games : []).toHaveLength(101);
    expect(requestLine(harness.api).filter((line) => line.startsWith('/ncaab/v1/bracket'))).toEqual([
      '/ncaab/v1/bracket?season=2026&per_page=100',
      '/ncaab/v1/bracket?season=2026&per_page=100&cursor=100',
    ]);
  });
});

describe('BalldontlieAdapter (NCAA basketball conference tournaments, read by their date windows, #2155)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  /** The Big East's semifinal and final days of March 2026, as the Season's windows span them. */
  const SPAN = { startsAt: new Date('2026-03-13T10:00:00Z'), endsAt: new Date('2026-03-15T10:00:00Z') };

  it('lists the Season\'s slate with the games list\'s games in its windows\' span as plays naming no place, each with its teams and id, beside the bracket\'s', async () => {
    const harness = setup();
    restore = harness.restore;

    const [event] = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { providerLeague: balldontlieLeague('ncaab'), seasonTypes: mappedSeasonTypes('ncaab'), providerSeasonId: '2025', dateWindow: SPAN })).rows;

    expect(event.providerSlots.filter((play) => play.place === null)).toEqual([
      { place: null, startsAt: new Date('2026-03-13T23:30:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-13T23:30:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['3103', '3104'], gameIds: ['9001102'] },
      { place: null, startsAt: new Date('2026-03-14T23:30:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2026-03-14T23:30:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['3101', '3103'], gameIds: ['9001103'] },
    ]);
    expect(event.providerSlots.some((play) => play.place !== null)).toBe(true);
    expect(requestLine(harness.api)).toContain('/ncaab/v1/games?start_date=2026-03-13&end_date=2026-03-15&per_page=100');
  });

  it('lists a slate\'s games that read beside its unread ones, a bracket game with the round its row names or none, and a window\'s game with no place (#4602)', async () => {
    const options = { providerLeague: balldontlieLeague('ncaab'), seasonTypes: mappedSeasonTypes('ncaab'), providerSeasonId: '2025', dateWindow: SPAN };
    const slateOf = async (routes: Record<string, FakeRoute>) => {
      const harness = setup({ ...defaultRoutes, ...routes });
      restore = harness.restore;
      const slate = await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, options);
      harness.restore();
      return slate;
    };
    const [first, second, ...others] = brackets.filter((row) => row.season === 2025);
    const { round: _round, ...roundless } = second;
    const unreadable = (row: BracketRow) => ({ ...row, date: '2026-03-17 23:40:00Z' });
    const listed = (rows: ReadonlyArray<Record<string, unknown>>): FakeRoute => () => ({ body: { data: rows, meta: { per_page: 100 } } });
    const [unread, otherDays] = [conferenceDays.filter((row) => row['id'] === 9001102), conferenceDays.filter((row) => row['id'] !== 9001102)];
    const unnamed = { home_team: { name: 'No id' } };
    const broken = [...unread.flatMap((row) => [{ ...row, ...unnamed }, { ...row, id: 9001199, date: '2026-03-13 23:30:00Z' }]), ...otherDays];
    const whole = await slateOf({ '/ncaab/v1/bracket': bracketRoute(others), '/ncaab/v1/games': listed(otherDays) });

    const short = await slateOf({ '/ncaab/v1/bracket': bracketRoute([unreadable(first), unreadable({ ...roundless, season: 2025 }), ...others]), '/ncaab/v1/games': listed(broken) });

    expect(short.rows).toEqual(whole.rows);
    expect(short.unreadGames.map((game) => [game.failedRow.externalId, game.place])).toEqual([[String(first['game_id']), post(Number(first['round']))], [String(second['game_id']), null], ['9001199', null], ['9001102', null]]);
  });

  it('lists a Season whose bracket is not out yet by its window\'s games alone, and nothing when it has neither', async () => {
    const harness = setup({ ...defaultRoutes, '/ncaab/v1/bracket': bracketRoute([]) });
    restore = harness.restore;
    const options = { providerLeague: balldontlieLeague('ncaab'), seasonTypes: mappedSeasonTypes('ncaab'), providerSeasonId: '2025' };

    const [event] = (await harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, { ...options, dateWindow: SPAN })).rows;
    expect([event.startDate, event.end?.at]).toEqual([new Date('2026-03-13T23:30:00.000Z'), new Date('2026-03-14T23:30:00.000Z')]);

    await expect(harness.adapter.getUpcomingEvents(Sport.BASKETBALL, undefined, options)).resolves.toEqual(allReadSlate([]));
  });

  it('gives an event playing date-window slots its window\'s games and their teams, never the bracket', async () => {
    const harness = setup();
    restore = harness.restore;

    const detail = await harness.adapter.getEventDetails('2025', feedScope('ncaab', '2025', [], undefined, { span: SPAN }));

    expect(detail?.games?.map((game) => [game.games[0].providerGameId, game.teams?.homeExternalId, game.teams?.awayExternalId, game.slotPlace])).toEqual([
      ['9001102', '3103', '3104', undefined],
      ['9001103', '3101', '3103', undefined],
    ]);
    expect(detail?.participants.map((team) => team.externalId)).toEqual(['3103', '3104', '3101']);
    expect(requestLine(harness.api)).toEqual(['/ncaab/v1/games?start_date=2026-03-13&end_date=2026-03-15&per_page=100']);
  });

  it('answers a window\'s game that does not read as unread in its field and its scores, and leaves out one whose date puts it outside the window', async () => {
    const broken = conferenceDays.map((row) => ({ ...row, home_team: row['id'] === 9001102 || !row.date.startsWith('2026-03-1') ? { name: 'No id' } : row['home_team'] }));
    const harness = setup({ ...defaultRoutes, '/ncaab/v1/games': gamesRoute(broken) }, Date.UTC(2026, 2, 13, 12));
    restore = harness.restore;
    const scope = feedScope('ncaab', '2025', [], undefined, { span: SPAN });

    const detail = await harness.adapter.getEventDetails('2025', scope);
    const scores = await harness.adapter.getLiveScores('2025', scope);

    expect([detail?.games?.map((game) => game.games[0].providerGameId), detail?.unreadGames.map((game) => game.failedRow.externalId)]).toEqual([['9001103'], ['9001102']]);
    expect(scores.category === 'GAME' ? scores.unreadGames.map((game) => game.failedRow.externalId) : null).toEqual(['9001102']);
  });

  it('reads nothing and gives no event for a date-window event whose windows are not set yet', async () => {
    const harness = setup();
    restore = harness.restore;

    await expect(harness.adapter.getEventDetails('2025', feedScope('ncaab', '2025', [], undefined, { span: null }))).resolves.toBeNull();
    expect(requestLine(harness.api)).toEqual([]);
  });

  it('gives a date-window event\'s live scores from the day\'s games list, every game, with the halves each says are over, and never reads the bracket', async () => {
    const harness = setup(defaultRoutes, Date.UTC(2026, 2, 13, 12));
    restore = harness.restore;

    const result = await harness.adapter.getLiveScores('2025', feedScope('ncaab', '2025', [], undefined, { span: SPAN }));

    const games = result.category === 'GAME' ? result.games : [];
    expect(games.map((game) => [game.providerGameId, game.state])).toEqual([
      ['9001101', ProviderGameState.FINAL],
      ['9001102', ProviderGameState.IN_PROGRESS],
      ['9001103', ProviderGameState.SCHEDULED],
    ]);
    expect(games[0].periodScores?.length).toBe(2);
    expect(requestLine(harness.api).filter((line) => line.startsWith('/ncaab/v1/bracket'))).toEqual([]);
  });
});


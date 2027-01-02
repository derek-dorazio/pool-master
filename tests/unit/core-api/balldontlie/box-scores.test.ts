import { Credential } from '../../../../packages/core-api/src/core/config';
import { z } from 'zod';
import { ProviderCode, Sport, SportStat, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { BOX_SCORE_ENDPOINTS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/box-score-contract';
import { ProviderLeagueRefusedError, ProviderLeagueUnknownError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { contractGapsAgainst } from '../../../support/balldontlie-contract-gaps';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { describeErrors, loadVendorSpec, readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's box score reads (#2026) against a fake BALLDONTLIE that checks every request and
 * reply against each league's vendored document, and the box score contract held against those
 * documents. The vendor's stats endpoints need a paid plan and the document gives no response
 * examples for them, so every fixture (`<league>/box-scores.json`) is written to the document.
 */

const API_KEY = 'test-api-key';

interface LeagueCase {
  code: string;
  /** The vendored document the league's endpoint is in. */
  spec: string;
  sport: Sport;
  path: string;
  /** The vendor's schema component of one row, and the adapter's. */
  component: string;
  /** The fixture's first line, as the adapter reads it, with the team the vendor names on it. */
  firstLine: { providerGameId: string; playerExternalId: string; playerName: string | null; teamExternalId: string | null; stats: Array<{ stat: SportStat; value: number }> };
}

const LEAGUES: LeagueCase[] = [
  {
    code: 'nfl', spec: 'nfl', sport: Sport.FOOTBALL, path: '/nfl/v1/stats', component: 'NFLStats',
    firstLine: { providerGameId: '7001', playerExternalId: '33', playerName: 'Patrick Mahomes', teamExternalId: '17', stats: [
      { stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.RUSHING_TOUCHDOWNS, value: 0 },
      { stat: SportStat.PASSING_YARDS, value: 291 }, { stat: SportStat.RUSHING_YARDS, value: 22 },
    ] },
  },
  {
    code: 'ncaaf', spec: 'ncaaf', sport: Sport.FOOTBALL, path: '/ncaaf/v1/player_stats', component: 'NCAAFPlayerStat',
    firstLine: { providerGameId: '9001', playerExternalId: '501', playerName: 'Arch Manning', teamExternalId: '251', stats: [
      { stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }, { stat: SportStat.RUSHING_TOUCHDOWNS, value: 1 },
      { stat: SportStat.PASSING_YARDS, value: 310 }, { stat: SportStat.RUSHING_YARDS, value: 45 },
    ] },
  },
  {
    code: 'nba', spec: 'nba', sport: Sport.BASKETBALL, path: '/nba/v1/stats', component: 'NBAStats',
    firstLine: { providerGameId: '15001', playerExternalId: '175', playerName: 'Shai Gilgeous-Alexander', teamExternalId: '21', stats: [
      { stat: SportStat.POINTS, value: 31 }, { stat: SportStat.REBOUNDS, value: 5 }, { stat: SportStat.ASSISTS, value: 6 },
    ] },
  },
  {
    code: 'wnba', spec: 'wnba', sport: Sport.BASKETBALL, path: '/wnba/v1/player_stats', component: 'WNBAPlayerStat',
    firstLine: { providerGameId: '2101', playerExternalId: '301', playerName: 'A\'ja Wilson', teamExternalId: '14', stats: [
      { stat: SportStat.POINTS, value: 27 }, { stat: SportStat.REBOUNDS, value: 11 }, { stat: SportStat.ASSISTS, value: 3 },
    ] },
  },
  {
    code: 'ncaab', spec: 'ncaab', sport: Sport.BASKETBALL, path: '/ncaab/v1/player_stats', component: 'NCAABPlayerStat',
    firstLine: { providerGameId: '3301', playerExternalId: '4001', playerName: 'Cooper Flagg', teamExternalId: '150', stats: [
      { stat: SportStat.POINTS, value: 22 }, { stat: SportStat.REBOUNDS, value: 9 }, { stat: SportStat.ASSISTS, value: 4 },
    ] },
  },
  {
    code: 'ncaaw', spec: 'ncaaw', sport: Sport.BASKETBALL, path: '/ncaaw/v1/player_stats', component: 'NCAAWPlayerStat',
    firstLine: { providerGameId: '3401', playerExternalId: '5001', playerName: 'Paige Bueckers', teamExternalId: '160', stats: [
      { stat: SportStat.POINTS, value: 28 }, { stat: SportStat.REBOUNDS, value: 6 }, { stat: SportStat.ASSISTS, value: 5 },
    ] },
  },
  {
    code: 'nhl', spec: 'nhl', sport: Sport.HOCKEY, path: '/nhl/v1/box_scores', component: 'NHLBoxScore',
    firstLine: { providerGameId: '2025030411', playerExternalId: '8478402', playerName: 'Connor McDavid', teamExternalId: '22', stats: [
      { stat: SportStat.GOALS, value: 1 }, { stat: SportStat.ASSISTS, value: 2 }, { stat: SportStat.SHOTS_ON_GOAL, value: 5 },
    ] },
  },
  {
    code: 'mlb', spec: 'mlb', sport: Sport.BASEBALL, path: '/mlb/v1/stats', component: 'MLBStats',
    firstLine: { providerGameId: '5550001', playerExternalId: '660271', playerName: 'Shohei Ohtani', teamExternalId: '14', stats: [
      { stat: SportStat.TOTAL_BASES, value: 6 }, { stat: SportStat.RUNS, value: 2 }, { stat: SportStat.RUNS_BATTED_IN, value: 3 },
      { stat: SportStat.WALKS, value: 1 }, { stat: SportStat.STOLEN_BASES, value: 1 },
    ] },
  },
  {
    code: 'epl', spec: 'epl', sport: Sport.SOCCER, path: '/epl/v2/player_match_stats', component: 'SoccerPlayerMatchStats',
    firstLine: { providerGameId: '12001', playerExternalId: '901', playerName: null, teamExternalId: '11', stats: [
      { stat: SportStat.GOALS, value: 2 }, { stat: SportStat.ASSISTS, value: 0 }, { stat: SportStat.SHOTS_ON_TARGET, value: 4 },
    ] },
  },
  {
    code: 'worldcup', spec: 'fifa', sport: Sport.SOCCER, path: '/fifa/worldcup/v1/player_match_stats', component: 'FIFAPlayerMatchStats',
    firstLine: { providerGameId: '64001', playerExternalId: '701', playerName: null, teamExternalId: '31', stats: [
      { stat: SportStat.GOALS, value: 1 }, { stat: SportStat.ASSISTS, value: 1 }, { stat: SportStat.SHOTS_ON_TARGET, value: 3 },
    ] },
  },
];

const fixtureRows = (league: LeagueCase) => z.object({ data: z.array(z.record(z.string(), z.unknown())) }).parse(readBalldontlieFixture(league.spec, 'box-scores.json')).data;

/** The fixture's rows of the games the request names, as the vendor filters by its game ids parameter. */
function boxScoreRoute(league: LeagueCase): FakeRoute {
  const param = BOX_SCORE_ENDPOINTS[league.code].gameIdsParam;
  return ({ query }) => {
    const ids = new Set(query.getAll(param).map(Number));
    const rows = fixtureRows(league).filter((row) => {
      const game = row['game'];
      const gameId = typeof game === 'object' && game !== null && 'id' in game ? game.id : undefined;
      return ids.has(Number(gameId ?? row['game_id'] ?? row['match_id']));
    });
    return { body: { data: rows, meta: { per_page: 100 } } };
  };
}

function setup(league: LeagueCase, route: FakeRoute = boxScoreRoute(league)): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league: league.spec, apiKey: API_KEY, routes: { [league.path]: route } });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    now: () => new Date(),
    apiKey: new Credential(API_KEY),
    sleep: () => Promise.resolve(),
  });
  return {
    adapter,
    api,
    restore: () => {
      global.fetch = originalFetch;
      expect(api.violations).toEqual([]);
    },
  };
}

describe('BALLDONTLIE box score fixtures and contract', () => {
  it.each(LEAGUES)('$code: box-scores.json fits the vendor document\'s response schema for GET $path and parses with the adapter\'s', (league) => {
    const spec = loadVendorSpec(league.spec);
    const validate = spec.responseValidator(league.path);
    const valid = validate(readBalldontlieFixture(league.spec, 'box-scores.json'));
    expect(describeErrors(validate)).toBe('');
    expect(valid).toBe(true);
    const parsed = BOX_SCORE_ENDPOINTS[league.code].rowSchema.safeParse(fixtureRows(league)[0]);
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it.each(LEAGUES)('$code: every stat column and the line\'s team read from $component are documented with a type the adapter accepts', (league) => {
    const spec = loadVendorSpec(league.spec);
    const ours = z.toJSONSchema(BOX_SCORE_ENDPOINTS[league.code].rowSchema, { io: 'input' }) as Record<string, unknown>;
    expect(contractGapsAgainst(spec, new Map())(ours, spec.component(league.component), league.component)).toEqual([]);
  });

  it.each(LEAGUES)('$code: reads each stat from one column only, so no stat line can carry a stat twice', (league) => {
    const stats = Object.values(BOX_SCORE_ENDPOINTS[league.code].columns);
    expect(stats).toHaveLength(new Set(stats).size);
  });

  it('flags a stat column the vendor does not document, so a renamed column cannot be read as an empty stat', () => {
    const spec = loadVendorSpec('nba');
    const renamed = z.toJSONSchema(z.object({ points: z.number().int().optional() })) as Record<string, unknown>;
    expect(contractGapsAgainst(spec, new Map())(renamed, spec.component('NBAStats'), 'NBAStats')).toEqual([
      'NBAStats.points: the adapter reads it, but the vendor documents no such field',
    ]);
  });
});

describe('BalldontlieAdapter.getBoxScores', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it.each(LEAGUES)('$code: reads each player\'s line in the games asked for, with only the stats the vendor sent a value for', async (league) => {
    const harness = setup(league);
    restore = harness.restore;

    const { rows: lines } = await harness.adapter.getBoxScores(league.sport, { providerLeague: balldontlieLeague(league.code), eventReadId: '2025', providerGameIds: [league.firstLine.providerGameId] });

    expect(lines[0]).toEqual(league.firstLine);
    expect(lines).toHaveLength(fixtureRows(league).length);
    expect(harness.api.requests.map((request) => request.path)).toEqual([league.path]);
  });

  it('asks for each game once, a page of games at a time', async () => {
    const nba = LEAGUES[2];
    const harness = setup(nba);
    restore = harness.restore;
    const ids = Array.from({ length: 150 }, (_, index) => String(20000 + index));

    await harness.adapter.getBoxScores(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), eventReadId: '2025', providerGameIds: [...ids, ids[0]] });

    expect(harness.api.requests.map((request) => request.query.getAll('game_ids[]').length)).toEqual([100, 50]);
  });

  it('keeps a player who played no minutes, since a line of zeros is still the player\'s box score', async () => {
    const nba = LEAGUES[2];
    const harness = setup(nba);
    restore = harness.restore;

    const { rows: lines } = await harness.adapter.getBoxScores(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), eventReadId: '2025', providerGameIds: ['15001'] });

    expect(lines[1]).toMatchObject({ playerExternalId: '176', stats: [{ stat: SportStat.POINTS, value: 0 }, { stat: SportStat.REBOUNDS, value: 0 }, { stat: SportStat.ASSISTS, value: 0 }] });
  });

  it('leaves out a stat the vendor sends as null: a goalie has no goals row, not a zero', async () => {
    const nhl = LEAGUES[6];
    const harness = setup(nhl);
    restore = harness.restore;

    const { rows: lines } = await harness.adapter.getBoxScores(Sport.HOCKEY, { providerLeague: balldontlieLeague('nhl'), eventReadId: '2025', providerGameIds: ['2025030411'] });

    expect(lines[1]).toMatchObject({ playerExternalId: '8471679', stats: [] });
  });

  it('reads nothing when no game is asked for, and none for a league with no box scores', async () => {
    const harness = setup(LEAGUES[0]);
    restore = harness.restore;

    await expect(harness.adapter.getBoxScores(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), eventReadId: '2025', providerGameIds: [] })).resolves.toEqual({ rows: [], failedRows: [] });
    await expect(harness.adapter.getBoxScores(Sport.GOLF, { providerLeague: balldontlieLeague('pga'), eventReadId: '2025', providerGameIds: ['1'] })).resolves.toEqual({ rows: [], failedRows: [] });
    expect(harness.api.requests).toHaveLength(0);
  });

  it('refuses a league code it does not read, reading nothing', async () => {
    const harness = setup(LEAGUES[0]);
    restore = harness.restore;

    await expect(harness.adapter.getBoxScores(Sport.FOOTBALL, { providerLeague: balldontlieLeague('cfl'), eventReadId: '2025', providerGameIds: ['1'] })).rejects.toBeInstanceOf(ProviderLeagueUnknownError);
    expect(harness.api.requests).toHaveLength(0);
  });

  it('refuses a game id that is no vendor game id before reading anything', async () => {
    const harness = setup(LEAGUES[0]);
    restore = harness.restore;

    await expect(harness.adapter.getBoxScores(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), eventReadId: '2025', providerGameIds: ['nfl-7001'] })).rejects.toBeInstanceOf(BalldontlieContractError);
    expect(harness.api.requests).toHaveLength(0);
  });

  it('says the plan refuses the league when the stats read is refused, as the free plan refuses every stats endpoint', async () => {
    const harness = setup(LEAGUES[0], () => ({ status: 401, body: { error: 'Unauthorized' } }));
    restore = harness.restore;

    await expect(harness.adapter.getBoxScores(Sport.FOOTBALL, { providerLeague: balldontlieLeague('nfl'), eventReadId: '2025', providerGameIds: ['7001'] })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });

  it('sets a Game aside as one failed row when a line of it cannot be read, and reads the other Games\' lines whole (#4494)', async () => {
    const line = (gameId: number, player: { id: number } | undefined, pts: number) => ({ pts, ...(player && { player: { ...player, first_name: 'A', last_name: 'Player' } }), game: { id: gameId, status_state: 'final' } });
    const harness = setup(LEAGUES[2], () => ({ body: { data: [line(15001, { id: 7 }, 3), line(15001, undefined, 2), line(15002, { id: 9 }, 11)], meta: { per_page: 100 } } }));
    restore = harness.restore;

    const read = await harness.adapter.getBoxScores(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), eventReadId: '2025', providerGameIds: ['15001', '15002'] });

    expect(read.rows.map((each) => [each.providerGameId, each.playerExternalId])).toEqual([['15002', '9']]);
    expect(read.failedRows).toEqual([{
      entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE,
      providerCode: ProviderCode.BALLDONTLIE, externalId: '15001', error: 'player not named: a box score row names no player',
    }]);
  });

  it('fails the whole read on a line that names no game, since no one can say whose box score is short of it', async () => {
    const harness = setup(LEAGUES[2], () => ({ body: { data: [{ pts: 3, player: { id: 7, first_name: 'A', last_name: 'Player' } }], meta: { per_page: 100 } } }));
    restore = harness.restore;

    await expect(harness.adapter.getBoxScores(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), eventReadId: '2025', providerGameIds: ['15001'] })).rejects.toThrow('a box score row names no game');
  });
});

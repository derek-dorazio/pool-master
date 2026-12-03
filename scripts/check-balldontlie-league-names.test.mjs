import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countLeagueNames, isCheckedFile } from './check-balldontlie-league-names.mjs';

const ADAPTER = 'packages/core-api/src/modules/ingestion/adapters/balldontlie';

describe('check-balldontlie-league-names (#2182)', () => {
  it('counts a planted league code, as a literal or a path segment, so a per-league branch fails the check', () => {
    assert.equal(countLeagueNames("if (league.code === 'nba') return 7;"), 1);
    assert.equal(countLeagueNames("const PATH = '/wnba/v1/games';"), 1);
    assert.equal(countLeagueNames('const key = "worldcup";'), 1);
  });

  it('counts a planted sport name and a planted round count', () => {
    assert.equal(countLeagueNames('const sport = Sport.BASKETBALL;'), 1);
    assert.equal(countLeagueNames('const NFL_POSTSEASON_ROUNDS = 4;'), 1);
    assert.equal(countLeagueNames('  championshipRound: 7,'), 1);
    assert.equal(countLeagueNames("  rounds: [{ name: 'Final', seriesLength: 7, seriesCount: 1 }],"), 2);
  });

  it('counts a league code as an unquoted key or a member reached by it, once for a row of the endpoint table', () => {
    assert.equal(countLeagueNames('const readers = { nba: () => reader };'), 1);
    assert.equal(countLeagueNames('const path = paths.wnba.games;'), 1);
    assert.equal(countLeagueNames('const path = BALLDONTLIE_PATHS.nhl.games;'), 1);
  });

  it('leaves an enum member read through its enum, a code inside a word, a contract identifier and a type annotation alone', () => {
    assert.equal(countLeagueNames('const set = ProviderWebhookEventSet.GOLF_ROUNDS;'), 0);
    assert.equal(countLeagueNames("const name = 'nbahistory';"), 0);
    assert.equal(countLeagueNames('const source = nbaPlayoffsSource(client, paths);'), 0);
    assert.equal(countLeagueNames('const nbaGames: Game[] = [];'), 0);
  });

  it('skips comment lines and a line the allow comment covers, on it or the line before', () => {
    assert.equal(countLeagueNames("// the 'nba' feed\n * Sport.GOLF in prose"), 0);
    assert.equal(countLeagueNames("const PATH = '/pga/v2/tournaments'; // poolmaster-allow-league-name: the vendor's endpoint path"), 0);
    assert.equal(countLeagueNames("// poolmaster-allow-league-name: the vendor's endpoint path\nconst PATH = '/pga/v2/tournaments';"), 0);
    assert.equal(countLeagueNames("// poolmaster-allow-league-name:\nconst PATH = '/pga/v2/tournaments';"), 1);
  });

  it('reads every adapter file but the endpoints\' response schemas', () => {
    assert.equal(isCheckedFile(`${ADAPTER}/nba-mapping.ts`), true);
    assert.equal(isCheckedFile(`${ADAPTER}/nfl-contract.ts`), false);
    assert.equal(isCheckedFile('packages/core-api/src/modules/events/service.ts'), false);
  });
});

import { Credential } from '../../../../packages/core-api/src/core/config';
import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's roster read for the NCAA leagues (#2930), men's and women's basketball and college
 * football, against a fake BALLDONTLIE that checks every request it sends, and every reply it is
 * given, against each league's vendored document: the league's active players, each with their
 * team and the position code the league's endpoint states, through the same read as every other
 * league's.
 */

const API_KEY = 'test-api-key';

function setup(league: string, routes: Record<string, FakeRoute>): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  const adapter = new BalldontlieAdapter({
    tuning: TEST_PROVIDER_CALL_TUNING,
    apiKey: new Credential(API_KEY),
    now: () => new Date(Date.UTC(2026, 10, 12)),
    sleep: () => Promise.resolve(),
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

describe('BalldontlieAdapter (NCAA rosters)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it.each([
    {
      league: 'ncaab', sport: Sport.BASKETBALL, path: '/ncaab/v1/players/active',
      first: { externalId: '4433', name: 'Cooper Flagg', teamExternalId: '150', teamName: 'Duke Blue Devils', positionCode: 'F' },
      codes: ['F', 'G', 'G', 'C', null, 'F'],
    },
    {
      league: 'ncaaw', sport: Sport.BASKETBALL, path: '/ncaaw/v1/players/active',
      first: { externalId: '8101', name: 'Paige Bueckers', teamExternalId: '41', teamName: 'UConn Huskies', positionCode: 'G' },
      codes: ['G', 'F', 'C', null, 'G'],
    },
    {
      league: 'ncaaf', sport: Sport.FOOTBALL, path: '/ncaaf/v1/players/active',
      first: { externalId: '9001', name: 'Fernando Mendoza', teamExternalId: '64', teamName: 'Indiana Hoosiers', positionCode: 'QB' },
      codes: ['QB', 'WR', 'WR', 'LB', null, 'RB'],
    },
  ])('reads the $league roster as every active player, with their team\'s feed id and name and the position code its endpoint states, no code for a player the feed gives none, and no team for a player on none', async ({ league, sport, path, first, codes }) => {
    const harness = setup(league, { [path]: () => ({ body: readBalldontlieFixture(league, 'players-active.json') }) });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(sport, { providerLeague: balldontlieLeague(league), providerSeasonId: '2026' });

    expect(roster[0]).toEqual(first);
    expect(roster.map((player) => player.positionCode)).toEqual(codes);
    expect(roster.find((player) => player.name === 'Free Agent')).toMatchObject({ teamExternalId: null, teamName: null });
    expect(requestLine(harness.api)).toEqual([`${path}?per_page=100`]);
  });

  it.each([
    ['ncaab', Sport.BASKETBALL, '/ncaab/v1/players/active'],
    ['ncaaf', Sport.FOOTBALL, '/ncaaf/v1/players/active'],
  ])('says the plan refuses the %s league when its active players read is refused', async (league, sport, path) => {
    const harness = setup(league, { [path]: () => ({ status: 401, body: { error: 'Unauthorized' } }) });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(sport, { providerLeague: balldontlieLeague(league), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });
});

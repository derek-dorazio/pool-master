import { Credential } from '../../../../packages/core-api/src/core/config';
import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderLeagueRefusedError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * The adapter's roster read for the series leagues (#2777) against a fake BALLDONTLIE that checks
 * every request it sends, and every reply it is given, against each league's vendored document:
 * the league's active players, each with their team and the position code the league's endpoint
 * states, through the same read as the NFL's.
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

describe('BalldontlieAdapter (series league rosters)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it.each([
    {
      league: 'nba', sport: Sport.BASKETBALL, path: '/nba/v1/players/active',
      first: { externalId: '175', name: 'Shai Gilgeous-Alexander', teamExternalId: '21', teamName: 'Oklahoma City Thunder', positionCode: 'G' },
      codes: ['G', 'G-F', 'F-C', 'G', 'C', 'F'],
    },
    {
      league: 'wnba', sport: Sport.BASKETBALL, path: '/wnba/v1/players/active',
      first: { externalId: '301', name: 'Napheesa Collier', teamExternalId: '8', teamName: 'Minnesota Lynx', positionCode: 'F' },
      codes: ['F', 'G', 'F-C', 'G'],
    },
    {
      league: 'mlb', sport: Sport.BASEBALL, path: '/mlb/v1/players/active',
      first: { externalId: '501', name: 'Vladimir Guerrero Jr.', teamExternalId: '14', teamName: 'Toronto Blue Jays', positionCode: '1B' },
      codes: ['1B', 'SS', 'SP', 'LF'],
    },
  ])('reads the $league roster as every active player, with their team\'s feed id and name and the position code its endpoint states, and none for a player on no team', async ({ league, sport, path, first, codes }) => {
    const harness = setup(league, { [path]: () => ({ body: readBalldontlieFixture(league, 'players-active.json') }) });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(sport, { providerLeague: balldontlieLeague(league), providerSeasonId: '2026' });

    expect(roster[0]).toEqual(first);
    expect(roster.map((player) => player.positionCode)).toEqual(codes);
    expect(roster.find((player) => player.name === 'Free Agent')).toMatchObject({ teamExternalId: null, teamName: null });
    expect(requestLine(harness.api)).toEqual([`${path}?per_page=100`]);
  });

  it('reads the NHL roster from its players list asked for the Season, each player on the one team they played for that season, and no team stated for a player listed on several', async () => {
    const harness = setup('nhl', { '/nhl/v1/players': () => ({ body: readBalldontlieFixture('nhl', 'players-2025.json') }) });
    restore = harness.restore;

    const { rows: roster } = await harness.adapter.getRoster(Sport.HOCKEY, { providerLeague: balldontlieLeague('nhl'), providerSeasonId: '2025' });

    expect(roster).toEqual([
      // Listed with his 2024 team too: only the Season's is read.
      { externalId: '8478402', name: 'Connor McDavid', teamExternalId: '22', teamName: 'Edmonton Oilers', positionCode: 'C' },
      // Two teams that season, neither stated as his now: list order is not a fact.
      { externalId: '8470621', name: 'Corey Perry', teamExternalId: null, teamName: null, positionCode: 'R', teamsUnstated: true },
      { externalId: '8478048', name: 'Igor Shesterkin', teamExternalId: '3', teamName: 'New York Rangers', positionCode: 'G' },
      { externalId: '8480000', name: 'Free Agent', teamExternalId: null, teamName: null, positionCode: 'D' },
      // One team listed twice is one team.
      { externalId: '8481000', name: 'Listed Twice', teamExternalId: '3', teamName: 'New York Rangers', positionCode: 'L' },
    ]);
    expect(requestLine(harness.api)).toEqual(['/nhl/v1/players?seasons=2025&per_page=100']);
  });

  it('refuses to read the NHL roster with no Season, since its players list unfiltered names every team of a whole career, and asks the feed nothing', async () => {
    const harness = setup('nhl', { '/nhl/v1/players': () => ({ body: readBalldontlieFixture('nhl', 'players-2025.json') }) });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.HOCKEY, { providerLeague: balldontlieLeague('nhl') })).rejects.toThrow('/nhl/v1/players');
    expect(requestLine(harness.api)).toEqual([]);
  });

  it('says the plan refuses a series league when its active players read is refused', async () => {
    const harness = setup('nba', { '/nba/v1/players/active': () => ({ status: 401, body: { error: 'Unauthorized' } }) });
    restore = harness.restore;

    await expect(harness.adapter.getRoster(Sport.BASKETBALL, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2026' })).rejects.toBeInstanceOf(ProviderLeagueRefusedError);
  });
});

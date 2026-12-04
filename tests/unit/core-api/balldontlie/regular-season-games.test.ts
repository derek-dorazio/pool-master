import { expect } from '@jest/globals';
import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { dateSpanQuery, START_END_DATE_REQUEST } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/provider-slot-places';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { nbaGames } from '../../../support/balldontlie-nba-routes';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_TEST_LEAGUES } from '../../../support/balldontlie-provider-rows';

// The adapter's read of a week's regular-season games (#2142, slice 26.4), for the first-game
// read: against a fake BALLDONTLIE that checks every request and reply against the vendor's
// published document, each league asked by its own date parameters and the regular season's
// season type, and only regular-season games of the season that start in the week kept.

const API_KEY = 'test-api-key';
/** A week of the 2025 season: Monday 2025-10-20 to Monday 2025-10-27, midnight Eastern. */
const WEEK = { startsAt: new Date('2025-10-20T04:00:00Z'), endsAt: new Date('2025-10-27T04:00:00Z') };

function setup(league: string, routes: Record<string, FakeRoute>): { adapter: BalldontlieAdapter; api: FakeBalldontlie; restore: () => void } {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let clock = Date.UTC(2025, 10, 1);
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
      expect(api.violations).toEqual([]);
    },
  };
}

/** A fixture row's team id under `key`, as its feed id. */
const teamIdOf = (row: Record<string, unknown>, key: string) => (row[key] as { id: number }).id;

const requestLines = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);

describe('dateSpanQuery', () => {
  it('asks for a span\'s first and last calendar day as a range, or lists every day it touches, its end excluded', () => {
    expect(dateSpanQuery(START_END_DATE_REQUEST, WEEK)).toEqual({ start_date: '2025-10-20', end_date: '2025-10-27' });
    expect(dateSpanQuery({ kind: 'DATES', param: 'dates[]' }, { startsAt: new Date('2025-10-20T04:00:00Z'), endsAt: new Date('2025-10-23T00:00:00Z') }))
      .toEqual({ 'dates[]': ['2025-10-20', '2025-10-21', '2025-10-22'] });
  });
});

describe('BalldontlieAdapter.getRegularSeasonGames', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('reads an NBA week by its start and end dates and the regular season\'s season type, keeping the season\'s regular-season games that start in the week, each with its id and its home and visiting teams', async () => {
    const [template] = nbaGames;
    const row = (id: number, datetime: string, status: 'final' | 'scheduled', postseason = false, season = 2025) => ({
      ...template, id, season, postseason, datetime, date: datetime.slice(0, 10), status_state: status,
    });
    const harness = setup('nba', {
      '/nba/v1/games': pagedRoute([
        row(1, '2025-10-21T23:30:00Z', 'final'),
        row(2, '2025-10-26T19:00:00Z', 'scheduled'),
        // The night of Sunday 26th, Eastern, but Monday in UTC: in the week.
        row(3, '2025-10-27T02:00:00Z', 'scheduled'),
        // After the week ends, though its UTC day is the range's last.
        row(4, '2025-10-27T23:00:00Z', 'scheduled'),
        row(5, '2025-10-22T23:00:00Z', 'final', true),
        row(6, '2025-10-22T23:00:00Z', 'final', false, 2024),
      ]),
    });
    restore = harness.restore;

    const games = await harness.adapter.getRegularSeasonGames(Sport.BASKETBALL, WEEK, { providerLeagueCode: 'nba', providerSeasonId: '2025' });

    const teams = [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'visitor_team'))];
    expect(games).toEqual([
      { providerGameId: '1', startsAt: new Date('2025-10-21T23:30:00Z'), completed: true, teams },
      { providerGameId: '2', startsAt: new Date('2025-10-26T19:00:00Z'), completed: false, teams },
      { providerGameId: '3', startsAt: new Date('2025-10-27T02:00:00Z'), completed: false, teams },
    ]);
    expect(requestLines(harness.api)).toEqual(['/nba/v1/games?seasons[]=2025&season_type=regular&start_date=2025-10-20&end_date=2025-10-27&per_page=100']);
  });

  it('reads an MLB week day by day with the postseason flag off', async () => {
    const [template] = (readBalldontlieFixture('mlb', 'games-2025-postseason.json') as { data: Array<Record<string, unknown>> }).data;
    const harness = setup('mlb', {
      '/mlb/v1/games': pagedRoute([{ ...template, id: 1, season: 2025, postseason: false, season_type: 'regular', date: '2025-10-21T23:05:00.000Z', status_state: 'final' } as { id: number }]),
    });
    restore = harness.restore;

    const games = await harness.adapter.getRegularSeasonGames(Sport.BASEBALL, WEEK, { providerLeagueCode: 'mlb', providerSeasonId: '2025' });

    expect(games).toEqual([{ providerGameId: '1', startsAt: new Date('2025-10-21T23:05:00.000Z'), completed: true, teams: [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'away_team'))] }]);
    const days = ['2025-10-20', '2025-10-21', '2025-10-22', '2025-10-23', '2025-10-24', '2025-10-25', '2025-10-26', '2025-10-27'].map((day) => `dates[]=${day}`).join('&');
    expect(requestLines(harness.api)).toEqual([`/mlb/v1/games?seasons[]=2025&postseason=false&${days}&per_page=100`]);
  });

  it('reads an NCAA basketball week from its games list by start and end dates, keeping the season\'s games that start in the week', async () => {
    const [template] = (readBalldontlieFixture('ncaab', 'games-conference-tournament-2026.json') as { data: Array<Record<string, unknown>> }).data;
    const row = (id: number, date: string, season = 2025) => ({ ...template, id, season, date, status_state: 'scheduled' });
    const harness = setup('ncaab', { '/ncaab/v1/games': pagedRoute([row(1, '2025-10-24T00:00:00.000Z'), row(2, '2025-10-24T01:00:00.000Z', 2024)]) });
    restore = harness.restore;

    const games = await harness.adapter.getRegularSeasonGames(Sport.BASKETBALL, WEEK, { providerLeagueCode: 'ncaab', providerSeasonId: '2025' });

    expect(games).toEqual([{ providerGameId: '1', startsAt: new Date('2025-10-24T00:00:00.000Z'), completed: false, teams: [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'visitor_team'))] }]);
    expect(requestLines(harness.api)).toEqual(['/ncaab/v1/games?start_date=2025-10-20&end_date=2025-10-27&per_page=100']);
  });
});

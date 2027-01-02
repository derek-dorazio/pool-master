import { Credential } from '../../../../packages/core-api/src/core/config';
import { StartPrecision } from '@poolmaster/shared/domain';
import { expect } from '@jest/globals';
import { EventGrouping, ProviderGameState, Sport } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { dateSpanQuery, START_END_DATE_REQUEST } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/provider-slot-places';
import { createFakeBalldontlie, pagedRoute, type FakeBalldontlie, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { nbaGames } from '../../../support/balldontlie-nba-routes';
import { readBalldontliePage } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { feedScope } from '../../../support/balldontlie-feed-scope';
import { z } from 'zod';
import { timed } from '../../../support/timed-starts';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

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
      expect(api.violations).toEqual([]);
    },
  };
}

/** A fixture row's team id under `key`, as its feed id. */
const teamIdOf = (row: Record<string, unknown>, key: string) => z.object({ id: z.number() }).parse(row[key]).id;

const requestLines = (api: FakeBalldontlie) => api.requests.map((request) => `${request.path}?${decodeURIComponent(request.query.toString())}`);

describe('dateSpanQuery', () => {
  it('asks for a span\'s first and last calendar day as a range, or lists every day it touches, its end excluded', () => {
    expect(dateSpanQuery(START_END_DATE_REQUEST, WEEK)).toEqual({ start_date: '2025-10-20', end_date: '2025-10-27' });
    expect(dateSpanQuery({ kind: 'DATES', param: 'dates[]' }, { startsAt: new Date('2025-10-20T04:00:00Z'), endsAt: new Date('2025-10-23T00:00:00Z') }))
      .toEqual({ 'dates[]': ['2025-10-20', '2025-10-21', '2025-10-22'] });
  });
});

describe('BalldontlieAdapter.getEventDetails for a week event', () => {
  const days = [{ seasonSlotId: 'week-1', week: { weekNumber: 1, ...WEEK } }];
  it.each([
    ['nba', '/nba/v1/games', { ...nbaGames[0], postseason: false, datetime: '2025-10-21T23:30:00Z', date: '2025-10-21' }],
    ['ncaab', '/ncaab/v1/games', { ...readBalldontliePage('ncaab', 'games-conference-tournament-2026.json').data[0], date: '2025-10-24T00:00:00.000Z' }],
  ])('fails the %s read with each row\'s reason when no game of its weeks could be read, rather than answering a week with no event (#4602)', async (league, path, game) => {
    const harness = setup(league, { [path]: () => ({ body: { data: [{ ...game, id: undefined, season: 2025 }], meta: { per_page: 100 } } }) });

    const read = harness.adapter.getEventDetails('2025', feedScope(league, '2025', [], EventGrouping.EVENT_PER_SLOT, null, days));

    await expect(read.finally(harness.restore)).rejects.toThrow(/did not match the documented contract/);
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

    const games = (await harness.adapter.getRegularSeasonGames(Sport.BASKETBALL, WEEK, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2025' })).rows;

    const teams = [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'visitor_team'))];
    expect(games).toEqual([
      { providerGameId: '1', startsAt: new Date('2025-10-21T23:30:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams },
      { providerGameId: '2', startsAt: new Date('2025-10-26T19:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams },
      { providerGameId: '3', startsAt: new Date('2025-10-27T02:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams },
    ]);
    expect(requestLines(harness.api)).toEqual(['/nba/v1/games?seasons[]=2025&season_type=regular&start_date=2025-10-20&end_date=2025-10-27&per_page=100']);
  });

  it('reads an MLB week day by day with the postseason flag off', async () => {
    const [template] = readBalldontliePage('mlb', 'games-2025-postseason.json').data;
    const harness = setup('mlb', {
      '/mlb/v1/games': pagedRoute([{ ...template, id: 1, season: 2025, postseason: false, season_type: 'regular', date: '2025-10-21T23:05:00.000Z', status_state: 'final' } as { id: number }]),
    });
    restore = harness.restore;

    const games = (await harness.adapter.getRegularSeasonGames(Sport.BASEBALL, WEEK, { providerLeague: balldontlieLeague('mlb'), providerSeasonId: '2025' })).rows;

    expect(games).toEqual([{ providerGameId: '1', startsAt: new Date('2025-10-21T23:05:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'away_team'))] }]);
    const days = ['2025-10-20', '2025-10-21', '2025-10-22', '2025-10-23', '2025-10-24', '2025-10-25', '2025-10-26', '2025-10-27'].map((day) => `dates[]=${day}`).join('&');
    expect(requestLines(harness.api)).toEqual([`/mlb/v1/games?seasons[]=2025&postseason=false&${days}&per_page=100`]);
  });

  it('reads an NCAA basketball week from its games list by start and end dates, keeping the season\'s games that start in the week', async () => {
    const [template] = readBalldontliePage('ncaab', 'games-conference-tournament-2026.json').data;
    const row = (id: number, date: string, season = 2025) => ({ ...template, id, season, date, status_state: 'scheduled' });
    const harness = setup('ncaab', { '/ncaab/v1/games': pagedRoute([row(1, '2025-10-24T00:00:00.000Z'), row(2, '2025-10-24T01:00:00.000Z', 2024)]) });
    restore = harness.restore;

    const games = (await harness.adapter.getRegularSeasonGames(Sport.BASKETBALL, WEEK, { providerLeague: balldontlieLeague('ncaab'), providerSeasonId: '2025' })).rows;

    expect(games).toEqual([{ providerGameId: '1', startsAt: new Date('2025-10-24T00:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams: [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'visitor_team'))] }]);
    expect(requestLines(harness.api)).toEqual(['/ncaab/v1/games?start_date=2025-10-20&end_date=2025-10-27&per_page=100']);
  });
});

describe('BalldontlieAdapter: a rating window\'s week event (26.4d)', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());
  const weekScope = (league: string) => feedScope(league, '2025', [], EventGrouping.EVENT_PER_SLOT, null, [{ seasonSlotId: 'week-1', week: { ...WEEK, weekNumber: 1 } }]);

  it('reads an NBA week event as its week\'s regular-season games, each a one-game match with no place and its teams as the field, and scores those games, one read of the week each', async () => {
    const [template] = nbaGames;
    const row = (id: number, datetime: string, postseason = false) => ({ ...template, id, season: 2025, postseason, datetime, date: datetime.slice(0, 10), status_state: 'final' });
    const harness = setup('nba', { '/nba/v1/games': pagedRoute([row(1, '2025-10-21T23:30:00Z'), row(5, '2025-10-22T23:00:00Z', true)]) });
    restore = harness.restore;
    const [home, away] = [String(teamIdOf(template, 'home_team')), String(teamIdOf(template, 'visitor_team'))];

    const detail = await harness.adapter.getEventDetails('2025', weekScope('nba'));
    const scores = await harness.adapter.getLiveScores('2025', weekScope('nba'));

    expect(detail?.games).toEqual([{ games: [{ providerGameId: '1', gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2025-10-21T23:30:00Z')) }]);
    expect(detail?.participants.map((team) => team.externalId)).toEqual([home, away]);
    expect(detail).toMatchObject({ externalId: '2025', providerSlots: [], startDate: new Date('2025-10-21T23:30:00Z') });
    expect(scores).toMatchObject({ category: 'GAME', games: [{ providerGameId: '1', gameNumber: 1, homeTeamExternalId: home, awayTeamExternalId: away, state: ProviderGameState.FINAL }] });
    expect(requestLines(harness.api)).toEqual(Array.from({ length: 2 }, () => '/nba/v1/games?seasons[]=2025&season_type=regular&start_date=2025-10-20&end_date=2025-10-27&per_page=100'));
  });

  it('reads an NCAA basketball week event from its games list, and reads nothing into a week with no game', async () => {
    const [template] = readBalldontliePage('ncaab', 'games-conference-tournament-2026.json').data;
    const harness = setup('ncaab', { '/ncaab/v1/games': pagedRoute([{ ...template, id: 7, season: 2025, date: '2025-10-24T00:00:00.000Z', status_state: 'final' }]) });
    restore = harness.restore;

    const detail = await harness.adapter.getEventDetails('2025', weekScope('ncaab'));
    const scores = await harness.adapter.getLiveScores('2025', weekScope('ncaab'));

    expect(detail?.games?.map((each) => each.games)).toEqual([[{ providerGameId: '7', gameNumber: 1 }]]);
    expect(scores).toMatchObject({ category: 'GAME', games: [{ providerGameId: '7', state: ProviderGameState.FINAL }] });

    const empty = setup('ncaab', { '/ncaab/v1/games': pagedRoute([]) });
    restore = () => { empty.restore(); harness.restore(); };
    await expect(empty.adapter.getEventDetails('2025', weekScope('ncaab'))).resolves.toBeNull();
  });
});

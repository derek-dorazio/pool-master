import { expect } from '@jest/globals';
import { z } from 'zod';
import { Credential } from '../../../../packages/core-api/src/core/config';
import { ProviderSeasonType, seasonPlace, Sport, SyncRowFailureReason, SyncWriteSubject, type ProviderPlace } from '../../../../packages/shared/domain';
import { BalldontlieAdapter } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { createFakeBalldontlie, pagedRoute, type FakeRoute } from '../../../support/balldontlie-fake-api';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { balldontlieLeague } from '../../../support/balldontlie-provider-rows';
import { mappedSeasonTypes } from '../../../support/provider-places';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

/**
 * A Season's lists with one row the adapter cannot read (#4602), for every league shape the adapter
 * reads: a slate's games, a tour's events and a league's teams. Each row is sent as the vendor's
 * document allows, without a field our mapping needs.
 */

const API_KEY = 'test-api-key';

const row = z.looseObject({ id: z.number().optional() });
type VendorRow = z.infer<typeof row>;
const rowsOf = (league: string, file: string) => z.object({ data: z.array(row) }).parse(readBalldontlieFixture(league, file)).data;
const page = (rows: readonly VendorRow[]): FakeRoute => pagedRoute(rows.map((each) => ({ ...each, id: each.id as number })));
const withoutId = ({ id: _id, ...rest }: VendorRow): VendorRow => rest;

/** What the adapter reads of a league from `routes`, its requests and the replies checked against the vendor document. */
async function reading<Answer>(league: string, routes: Record<string, FakeRoute>, read: (adapter: BalldontlieAdapter) => Promise<Answer>): Promise<Answer> {
  const api = createFakeBalldontlie({ league, apiKey: API_KEY, routes });
  const originalFetch = global.fetch;
  global.fetch = api.fetch;
  let clock = Date.UTC(2026, 10, 10);
  try {
    return await read(new BalldontlieAdapter({
      tuning: TEST_PROVIDER_CALL_TUNING, apiKey: new Credential(API_KEY),
      now: () => new Date(clock), sleep: (ms) => { clock += ms; return Promise.resolve(); },
    }));
  } finally {
    global.fetch = originalFetch;
    expect(api.violations).toEqual([]);
  }
}

const UNREADABLE = { failureReason: SyncRowFailureReason.UNREADABLE, error: expect.any(String) };
const regular = (place: number) => seasonPlace(ProviderSeasonType.REGULAR_SEASON, place);
const postseason = (place: number) => seasonPlace(ProviderSeasonType.POSTSEASON, place);

interface SlateLeague {
  league: string;
  sport: Sport;
  spec: string;
  path: string;
  season: string;
  games: VendorRow[];
  /** One game sent without a field it cannot be read without. */
  unreadable: (game: VendorRow) => VendorRow;
  /** Where the unread game's row still puts it; null where the league's rows name no place. */
  place: ProviderPlace | null;
}

const withoutDate = ({ date: _date, ...game }: VendorRow): VendorRow => game;
const withoutDatetime = ({ datetime: _datetime, ...game }: VendorRow): VendorRow => game;
const SLATES: SlateLeague[] = [
  { league: 'nfl', sport: Sport.FOOTBALL, spec: 'nfl', path: '/nfl/v1/games', season: '2025', games: rowsOf('nfl', 'games-2025-postseason.json'), unreadable: withoutDate, place: postseason(1) },
  { league: 'ncaaf', sport: Sport.FOOTBALL, spec: 'ncaaf', path: '/ncaaf/v1/games', season: '2025', games: rowsOf('ncaaf', 'games-2025-season.json'), unreadable: withoutId, place: seasonPlace(ProviderSeasonType.WHOLE_SEASON, 14) },
  { league: 'epl', sport: Sport.SOCCER, spec: 'epl', path: '/epl/v2/matches', season: '2026', games: rowsOf('epl', 'matches-2026.json'), unreadable: withoutDate, place: regular(11) },
  { league: 'worldcup', sport: Sport.SOCCER, spec: 'fifa', path: '/fifa/worldcup/v1/matches', season: '2022', games: rowsOf('fifa', 'matches-2022.json').slice(1), unreadable: withoutDatetime, place: postseason(2) },
  { league: 'nba', sport: Sport.BASKETBALL, spec: 'nba', path: '/nba/v1/games', season: '2024', games: rowsOf('nba', 'games-2024-finals.json'), unreadable: withoutId, place: null },
];

/** A series league's slate is asked for one season type at a time: every game here is a playoff game, none a play-in's. */
const slatePage = (games: readonly VendorRow[]): FakeRoute => (request) => page(request.query.get('season_type') === 'playin' ? [] : games)(request);
const slateOf = (slate: SlateLeague, games: readonly VendorRow[]) => reading(slate.spec, { [slate.path]: slatePage(games) }, (adapter) => adapter.getUpcomingEvents(slate.sport, undefined, {
  providerLeague: balldontlieLeague(slate.league), seasonTypes: mappedSeasonTypes(slate.league), providerSeasonId: slate.season, dateWindow: null,
}));

describe('BalldontlieAdapter: a Season\'s slate with a game that could not be read (#4602)', () => {
  it.each(SLATES)('lists the $league games that read, and the unread one beside them with the place its row still names', async (slate) => {
    const [first, ...rest] = slate.games;
    const whole = await slateOf(slate, rest);

    const short = await slateOf(slate, [slate.unreadable(first), ...rest]);

    expect(whole.rows[0].providerSlots.length).toBeGreaterThan(0);
    expect(short.rows).toEqual(whole.rows);
    expect(short.failedRows).toEqual([]);
    expect(short.unreadGames).toEqual([{ failedRow: expect.objectContaining({ ...UNREADABLE, entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME }), place: slate.place }]);
    expect(whole.unreadGames).toEqual([]);
  });

  it.each(SLATES)('fails the $league read when not one of its games could be read, rather than listing a Season with none', async (slate) => {
    await expect(slateOf(slate, slate.games.map(slate.unreadable))).rejects.toThrow();
  });
});

describe('BalldontlieAdapter: an unread World Cup match and the edition it names (#4602)', () => {
  const [worldCup] = SLATES.filter(({ league }) => league === 'worldcup');
  const [first, ...rest] = worldCup.games;

  it.each([
    ['leaves out one filed under another edition', { ...first, season: { year: 2018 } }, 0],
    ['counts one that names no edition, which may be this one\'s', (({ season: _season, ...match }) => match)(first), 1],
  ])('%s', async (_case, match, unread) => {
    const slate = await slateOf(worldCup, [{ ...match, datetime: '2022-12-03 15:00:00Z' }, ...rest]);

    expect(slate.unreadGames).toHaveLength(unread);
  });
});

interface TeamsLeague { league: string; sport: Sport; spec: string; path: string; file: string }
const TEAMS: TeamsLeague[] = [
  { league: 'nfl', sport: Sport.FOOTBALL, spec: 'nfl', path: '/nfl/v1/teams', file: 'teams.json' },
  { league: 'ncaaf', sport: Sport.FOOTBALL, spec: 'ncaaf', path: '/ncaaf/v1/teams', file: 'teams.json' },
  { league: 'epl', sport: Sport.SOCCER, spec: 'epl', path: '/epl/v2/teams', file: 'teams-2026.json' },
  { league: 'worldcup', sport: Sport.SOCCER, spec: 'fifa', path: '/fifa/worldcup/v1/teams', file: 'teams.json' },
  { league: 'ncaab', sport: Sport.BASKETBALL, spec: 'ncaab', path: '/ncaab/v1/teams', file: 'teams.json' },
  { league: 'nba', sport: Sport.BASKETBALL, spec: 'nba', path: '/nba/v1/teams', file: 'teams.json' },
  { league: 'wnba', sport: Sport.BASKETBALL, spec: 'wnba', path: '/wnba/v1/teams', file: 'teams.json' },
  { league: 'nhl', sport: Sport.HOCKEY, spec: 'nhl', path: '/nhl/v1/teams', file: 'teams.json' },
  { league: 'mlb', sport: Sport.BASEBALL, spec: 'mlb', path: '/mlb/v1/teams', file: 'teams.json' },
  { league: 'f1', sport: Sport.AUTO_RACING, spec: 'f1', path: '/f1/v1/drivers', file: 'drivers.json' },
  { league: 'pga', sport: Sport.GOLF, spec: 'pga', path: '/pga/v1/players', file: 'players.json' },
];

describe('BalldontlieAdapter: a league\'s teams, drivers or golfers with one that could not be read (#4602)', () => {
  const participantsOf = ({ league, sport, spec, path }: TeamsLeague, rows: readonly VendorRow[]) => reading(spec, { [path]: page(rows) }, (adapter) =>
    adapter.getLeagueParticipants(sport, { providerLeague: balldontlieLeague(league), providerSeasonId: '2026' }));

  it.each(TEAMS)('answers the $league list\'s others, and that one as a failed row', async (league) => {
    const [first, ...rest] = rowsOf(league.spec, league.file);
    const whole = await participantsOf(league, rest);

    const short = await participantsOf(league, [withoutId(first), ...rest]);

    expect(whole.rows.length).toBeGreaterThan(0);
    expect(short).toEqual({ rows: whole.rows, failedRows: [expect.objectContaining({ ...UNREADABLE, entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT })] });
  });

  it.each(TEAMS)('fails the $league read when not one could be read', async (league) => {
    await expect(participantsOf(league, rowsOf(league.spec, league.file).map(withoutId))).rejects.toThrow();
  });
});

describe('BalldontlieAdapter: a tour\'s events with one that could not be read (#4602)', () => {
  const tourOf = (league: string, sport: Sport, providerSeasonId: string, routes: Record<string, FakeRoute>) => reading(league, routes, (adapter) => adapter.getUpcomingEvents(sport, undefined, {
    providerLeague: balldontlieLeague(league), seasonTypes: mappedSeasonTypes(league), providerSeasonId, dateWindow: null,
  }));
  const tournaments = (rows: readonly VendorRow[]) => tourOf('pga', Sport.GOLF, '2026', { '/pga/v2/tournaments': page(rows) });
  const weekends = (sessions: readonly VendorRow[]) => tourOf('f1', Sport.AUTO_RACING, '2025', { '/f1/v1/events': page(rowsOf('f1', 'events-2025.json')), '/f1/v1/sessions': page(sessions) });
  const withoutEvent = ({ event: _event, ...session }: VendorRow): VendorRow => session;

  it('lists the golf tour\'s other tournaments, and that one as a failed row', async () => {
    const [first, ...rest] = rowsOf('pga', 'tournaments-2026.json');
    const whole = await tournaments(rest);

    const short = await tournaments([{ ...first, name: '' }, ...rest]);

    expect(whole.rows.length).toBeGreaterThan(0);
    expect(short).toEqual({ rows: whole.rows, failedRows: [expect.objectContaining({ ...UNREADABLE, entityType: SyncWriteSubject.SPORT_EVENT })], unreadGames: [] });
  });

  it('sets a race weekend aside whole, as one failed row under its own id, when one of its sessions could not be read: its rounds are its sessions', async () => {
    const [first, ...rest] = rowsOf('f1', 'sessions-2025.json');
    const whole = await weekends([first, ...rest]);

    const short = await weekends([withoutId(first), ...rest]);

    expect(whole.rows.map((event) => event.externalId)).toEqual(['1108', '1124']);
    expect(short).toEqual({ rows: [whole.rows[1]], failedRows: [expect.objectContaining({ ...UNREADABLE, entityType: SyncWriteSubject.SPORT_EVENT, externalId: '1108' })], unreadGames: [] });
  });

  it('fails the race read when an unread session names no weekend, as it may be any weekend\'s', async () => {
    const [first, ...rest] = rowsOf('f1', 'sessions-2025.json');

    await expect(weekends([withoutEvent(first), ...rest])).rejects.toThrow();
  });
});

interface RegularSeasonLeague { league: string; sport: Sport; path: string; file: string; asRegularSeason: Record<string, unknown> }
const REGULAR_SEASONS: RegularSeasonLeague[] = [
  { league: 'nba', sport: Sport.BASKETBALL, path: '/nba/v1/games', file: 'games-2024-finals.json', asRegularSeason: { postseason: false, datetime: '2025-10-21T23:30:00Z', date: '2025-10-21' } },
  { league: 'mlb', sport: Sport.BASEBALL, path: '/mlb/v1/games', file: 'games-2025-postseason.json', asRegularSeason: { postseason: false, season_type: 'regular', date: '2025-10-21T23:05:00.000Z' } },
  { league: 'ncaab', sport: Sport.BASKETBALL, path: '/ncaab/v1/games', file: 'games-conference-tournament-2026.json', asRegularSeason: { date: '2025-10-24T00:00:00.000Z' } },
];

describe('BalldontlieAdapter: a week\'s regular-season games with one that could not be read (#4602)', () => {
  const week = { startsAt: new Date('2025-10-20T04:00:00Z'), endsAt: new Date('2025-10-27T04:00:00Z') };
  const weekOf = ({ league, sport, path }: RegularSeasonLeague, games: readonly VendorRow[]) => reading(league, { [path]: page(games) }, (adapter) =>
    adapter.getRegularSeasonGames(sport, week, { providerLeague: balldontlieLeague(league), providerSeasonId: '2025' }));
  const gamesOf = ({ league, file, asRegularSeason }: RegularSeasonLeague) => [1, 2].map((id): VendorRow => ({ ...rowsOf(league, file)[0], ...asRegularSeason, id, season: 2025 }));

  it.each(REGULAR_SEASONS)('answers the $league game that read, and the other as a failed row', async (league) => {
    const [first, second] = gamesOf(league);

    const short = await weekOf(league, [withoutId(first), second]);

    expect(short.rows.map((game) => game.providerGameId)).toEqual(['2']);
    expect(short.failedRows).toEqual([expect.objectContaining({ ...UNREADABLE, entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME })]);
  });

  it.each(REGULAR_SEASONS)('fails the $league read when not one game of the week could be read', async (league) => {
    await expect(weekOf(league, gamesOf(league).map(withoutId))).rejects.toThrow();
  });
});

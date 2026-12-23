import { expectDefined } from '../../../support/expect-defined';
import { Sport, StartPrecision } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { wnbaGameListSchema, wnbaTeamListSchema, type WnbaGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/wnba-contract';
import { toWnbaPlayoffGame, toWnbaPlayoffTeam } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/wnba-mapping';
import { toPlayoffSeriesGames, hasTeams } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { toPlayoffsEvent } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { readBalldontlieFixture, readRecordedResponse } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/** The row at `index`; a fixture without one is a broken fixture. */
function rowAt<Row>(rows: readonly Row[], index: number): Row {
  const row = rows.at(index);
  if (row === undefined) throw new Error(`the fixture has no row ${String(index)}`);
  return row;
}

/** A copy of the game without one field, as a vendor row that leaves it out. */
function without(game: WnbaGame, field: keyof WnbaGame): WnbaGame {
  const copy = { ...game };
  delete copy[field];
  return copy;
}

const gamesIn = (file: string): WnbaGame[] => wnbaGameListSchema.parse(readBalldontlieFixture('wnba', file)).data;
const season2025 = gamesIn('games-2025.json');
const partial = gamesIn('games-2026-partial.json');
const regularSeason = rowAt(partial, 0);
const playoffFinal = rowAt(partial, 1);
const aces = rowAt(wnbaTeamListSchema.parse(readBalldontlieFixture('wnba', 'teams.json')).data, 2);

describe('WNBA playoffs league', () => {
  it('groups a real postseason\'s games into its 7 series, one per pair of teams, with no round counted from them', () => {
    const series = toPlayoffSeriesGames(season2025.map((game) => toWnbaPlayoffGame(game, BALLDONTLIE_PATHS.wnba.games)).filter(hasTeams).filter((game) => game.postseason));

    expect(series).toHaveLength(7);
  });

  it('gives each series\' later games their own start and Game 1 none, since Game 1\'s start is the series\' own', () => {
    const series = toPlayoffSeriesGames(season2025.map((game) => toWnbaPlayoffGame(game, BALLDONTLIE_PATHS.wnba.games)).filter(hasTeams).filter((game) => game.postseason));

    for (const { games, scheduledAt } of series) {
      const [gameOne, ...later] = games;
      expect(gameOne.startsAt).toBeUndefined();
      const starts = later.map((each) => expectDefined(each.startsAt).at.getTime());
      expect(starts.every((start, index) => start > (index === 0 ? expectDefined(scheduledAt).at.getTime() : starts[index - 1]))).toBe(true);
    }
    expect(series.some(({ games }) => games.length > 1)).toBe(true);
  });
});

describe('toWnbaPlayoffTeam', () => {
  it('keeps the team\'s id and full name, with its abbreviation, and its conference as the feed codes it', () => {
    expect(toWnbaPlayoffTeam(aces, '/wnba/v1/teams')).toEqual({
      id: 7,
      name: 'Las Vegas Aces',
      abbreviation: 'LVA',
      conference: { providerCode: 'Western Conference' },
    });
  });

  it('refuses a team with no id or no full name, naming the field and the path', () => {
    expect(() => toWnbaPlayoffTeam({ full_name: 'Las Vegas Aces' }, '/wnba/v1/teams')).toThrow(new BalldontlieContractError('/wnba/v1/teams', ['a team has no id']));
    expect(() => toWnbaPlayoffTeam({ id: 7 }, '/wnba/v1/teams')).toThrow(new BalldontlieContractError('/wnba/v1/teams', ['team 7 has no full_name']));
  });
});

describe('toWnbaPlayoffGame', () => {
  it('reads whether a game is a playoff game from its postseason flag', () => {
    expect(toWnbaPlayoffGame(playoffFinal, BALLDONTLIE_PATHS.wnba.games).postseason).toBe(true);
    expect(toWnbaPlayoffGame(regularSeason, BALLDONTLIE_PATHS.wnba.games).postseason).toBe(false);
  });

  it('places a game at its tip-off and reads its season, teams, state and score', () => {
    expect(toWnbaPlayoffGame(playoffFinal, BALLDONTLIE_PATHS.wnba.games)).toMatchObject({
      id: 4262001,
      season: 2026,
      start: Date.parse('2026-09-13T19:00:00.000Z'),
      home: { id: 8, name: 'Minnesota Lynx' },
      away: { id: 10, name: 'Phoenix Mercury' },
      state: 'final',
      homeScore: 91,
      awayScore: 80,
    });
  });

  it('reads a game the vendor sends with no score as no score', () => {
    expect(toWnbaPlayoffGame(without(without(playoffFinal, 'home_score'), 'away_score'), BALLDONTLIE_PATHS.wnba.games)).toMatchObject({ homeScore: null, awayScore: null });
  });

  it.each(['id', 'season', 'postseason', 'date', 'home_team', 'visitor_team'] as const)('refuses a game with no %s, naming it', (field) => {
    const row = field === 'id' ? 'game (no id)' : 'game 4262001';
    expect(() => toWnbaPlayoffGame(without(playoffFinal, field), BALLDONTLIE_PATHS.wnba.games)).toThrow(new BalldontlieContractError('/wnba/v1/games', [`${row} has no ${field}`]));
  });

  it('makes a full playoffs, eight teams to Finals won four games to none, an event of 2025', () => {
    const event = toPlayoffsEvent(Sport.BASKETBALL, '2025', { series: season2025.map((game) => toWnbaPlayoffGame(game, BALLDONTLIE_PATHS.wnba.games)).filter(hasTeams).filter((game) => game.postseason), playIn: [] });
    expect(event).toMatchObject({
      externalId: '2025',
      sport: Sport.BASKETBALL,
      startDate: new Date('2025-09-14T23:30:00.000Z'),
      end: { at: new Date('2025-10-09T23:30:00.000Z'), precision: StartPrecision.DATE_TIME },
    });
  });
});

describe('the WNBA as the live feed sends it (recorded, #2797)', () => {
  const games = wnbaGameListSchema.parse(readRecordedResponse('wnba', 'recorded-games-2025-playoffs.json')).data.map((game) => toWnbaPlayoffGame(game, BALLDONTLIE_PATHS.wnba.games)).filter(hasTeams);

  it('groups the recorded 2025 playoffs\' games into the 7 series of that year\'s bracket, every game marked a playoff game', () => {
    expect(games.every((game) => game.postseason)).toBe(true);
    expect(toPlayoffSeriesGames(games)).toHaveLength(7);
  });

  it('parses the recorded teams list, whose all-star, national and placeholder sides the feed sends with a null conference, and reads every row as a team, since a Season row is decided by its games, not by the list', () => {
    const teams = wnbaTeamListSchema.parse(readRecordedResponse('wnba', 'recorded-teams.json')).data;
    const names = teams.map((team) => toWnbaPlayoffTeam(team, BALLDONTLIE_PATHS.wnba.teams).name);
    expect(names).toHaveLength(teams.length);
    expect(names).toEqual(expect.arrayContaining(['Las Vegas Aces', 'TEAM CLARK', 'Houston Comets']));
  });
});

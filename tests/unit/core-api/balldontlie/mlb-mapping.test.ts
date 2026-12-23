import { expectDefined } from '../../../support/expect-defined';
import { isRoundlessPostseason, Sport, StartPrecision } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { mlbGameListSchema, mlbTeamListSchema, type MlbGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/mlb-contract';
import { isMlbClub, toMlbPlayoffGame, toMlbPlayoffTeam } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/mlb-mapping';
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
function without(game: MlbGame, field: keyof MlbGame): MlbGame {
  const copy = { ...game };
  delete copy[field];
  return copy;
}

const gamesIn = (file: string): MlbGame[] => mlbGameListSchema.parse(readBalldontlieFixture('mlb', file)).data;
const postseason2025 = gamesIn('games-2025-postseason.json');
const partial = gamesIn('games-2026-postseason-partial.json');
const partialFinal = rowAt(partial, 0);
const partialScheduled = rowAt(partial, 2);
const dodgers = rowAt(mlbTeamListSchema.parse(readBalldontlieFixture('mlb', 'teams.json')).data, 10);

describe('MLB postseason league', () => {
  it('groups a real postseason\'s games into its 11 series, one per pair of teams, with no round counted from them', () => {
    const series = toPlayoffSeriesGames(postseason2025.map((game) => toMlbPlayoffGame(game, BALLDONTLIE_PATHS.mlb.games)).filter(hasTeams));

    expect(series).toHaveLength(11);
  });
});

describe('toMlbPlayoffTeam', () => {
  it('keeps the team\'s id and full display name, with its abbreviation, and its league and division as the feed codes them', () => {
    expect(toMlbPlayoffTeam(dodgers, '/mlb/v1/teams')).toEqual({
      id: 18,
      name: 'Los Angeles Dodgers',
      abbreviation: 'LAD',
      conference: { providerCode: 'National', divisionProviderCode: 'West' },
    });
  });

  it('refuses a team with no id or no display name, naming the field and the path', () => {
    expect(() => toMlbPlayoffTeam({ display_name: 'Los Angeles Dodgers' }, '/mlb/v1/teams')).toThrow(new BalldontlieContractError('/mlb/v1/teams', ['a team has no id']));
    expect(() => toMlbPlayoffTeam({ id: 18 }, '/mlb/v1/teams')).toThrow(new BalldontlieContractError('/mlb/v1/teams', ['team 18 has no display_name']));
  });
});

describe('isMlbClub', () => {
  it('keeps a team of the American or the National League', () => {
    expect(isMlbClub(dodgers)).toBe(true);
    expect(isMlbClub({ ...dodgers, league: 'American' })).toBe(true);
  });

  it('leaves out a team of no league, such as an All-Star side with a blank league, or one that names none', () => {
    expect(isMlbClub({ id: 31, display_name: 'American League All-Stars', league: '', division: '' })).toBe(false);
    expect(isMlbClub({ id: 32, display_name: 'Team With No League' })).toBe(false);
  });
});

describe('toMlbPlayoffGame', () => {
  it('places a game at its first pitch and takes each side\'s runs as its score', () => {
    expect(toMlbPlayoffGame(partialFinal, BALLDONTLIE_PATHS.mlb.games)).toMatchObject({
      id: 5066001,
      season: 2026,
      start: Date.parse('2026-09-29T18:08:00.000Z'),
      home: { id: 10, name: 'New York Yankees' },
      away: { id: 7, name: 'Detroit Tigers' },
      state: 'final',
      homeScore: 4,
      awayScore: 1,
    });
  });

  it('reads a game with no line yet, before the first pitch, as no score', () => {
    expect(toMlbPlayoffGame(partialScheduled, BALLDONTLIE_PATHS.mlb.games)).toMatchObject({ state: 'scheduled', homeScore: null, awayScore: null });
    expect(toMlbPlayoffGame({ ...partialFinal, home_team_data: {}, away_team_data: {} }, BALLDONTLIE_PATHS.mlb.games)).toMatchObject({ homeScore: null, awayScore: null });
  });

  it.each(['id', 'season', 'postseason', 'date', 'home_team', 'away_team'] as const)('refuses a game with no %s, naming it', (field) => {
    const row = field === 'id' ? 'game (no id)' : 'game 5066001';
    expect(() => toMlbPlayoffGame(without(partialFinal, field), BALLDONTLIE_PATHS.mlb.games)).toThrow(new BalldontlieContractError('/mlb/v1/games', [`${row} has no ${field}`]));
  });

  it('refuses a game whose side has no team id, naming the games path', () => {
    expect(() => toMlbPlayoffGame({ ...partialFinal, away_team: { display_name: 'Detroit Tigers' } }, BALLDONTLIE_PATHS.mlb.games))
      .toThrow(new BalldontlieContractError('/mlb/v1/games', ['a team has no id']));
  });

  it('makes a full postseason, twelve teams to a World Series won four games to three, an event of 2025', () => {
    const event = toPlayoffsEvent(Sport.BASEBALL, '2025', { series: postseason2025.map((game) => toMlbPlayoffGame(game, BALLDONTLIE_PATHS.mlb.games)).filter(hasTeams), playIn: [] });
    expect(event).toMatchObject({
      externalId: '2025',
      sport: Sport.BASEBALL,
      startDate: new Date('2025-09-30T23:08:00.000Z'),
      end: { at: new Date('2025-10-30T23:08:00.000Z'), precision: StartPrecision.DATE_TIME },
    });
  });

  it('gives each series one play marked the postseason with no round and its two teams, from Game 1 to its last game, so the events sync places it by the bracket match they hold and never by a counted round', () => {
    const event = toPlayoffsEvent(Sport.BASEBALL, '2025', { series: postseason2025.map((game) => toMlbPlayoffGame(game, BALLDONTLIE_PATHS.mlb.games)).filter(hasTeams), playIn: [] });
    expect(event.providerSlots).toHaveLength(11);
    expect(event.providerSlots.every((play) => isRoundlessPostseason(play.place) && play.teams?.length === 2)).toBe(true);
    expect(event.providerSlots.at(-1)?.endsAt).toEqual(new Date('2025-10-30T23:08:00.000Z'));
  });

});

describe('MLB games and teams as the live feed sends them (recorded, #2797)', () => {
  const games = mlbGameListSchema.parse(readRecordedResponse('mlb', 'recorded-games-2025-postseason.json')).data.map((game) => toMlbPlayoffGame(game, BALLDONTLIE_PATHS.mlb.games)).filter(hasTeams);

  it('groups the recorded 2025 postseason\'s games into its 11 series, the Wild Card Series to the World Series', () => {
    expect(toPlayoffSeriesGames(games)).toHaveLength(11);
  });

  it('reads an 18-inning World Series game\'s final score from its runs', () => {
    const longest = expectDefined(games.find((game) => game.id === 4854115));
    expect([longest.homeScore, longest.awayScore]).toEqual([6, 5]);
  });

  it('keeps all 30 clubs of the recorded teams list', () => {
    expect(mlbTeamListSchema.parse(readRecordedResponse('mlb', 'recorded-teams.json')).data.filter(isMlbClub)).toHaveLength(30);
  });
});

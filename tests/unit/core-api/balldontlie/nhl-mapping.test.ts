import { Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { nhlGameListSchema, nhlTeamListSchema, type NhlGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nhl-contract';
import { isNhlFranchise, toNhlPlayoffGame, toNhlPlayoffTeam } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nhl-mapping';
import { toPlayoffSeriesGames } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { toPlayoffsEvent } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/** The row at `index`; a fixture without one is a broken fixture. */
function rowAt<Row>(rows: readonly Row[], index: number): Row {
  const row = rows.at(index);
  if (row === undefined) throw new Error(`the fixture has no row ${String(index)}`);
  return row;
}

/** A copy of the game without one field, as a vendor row that leaves it out. */
function without(game: NhlGame, field: keyof NhlGame): NhlGame {
  const copy = { ...game };
  delete copy[field];
  return copy;
}

const gamesIn = (file: string): NhlGame[] => nhlGameListSchema.parse(readBalldontlieFixture('nhl', file)).data;
const postseason2024 = gamesIn('games-2024-postseason.json');
const partial = gamesIn('games-2025-postseason-partial.json');
const partialFinal = rowAt(partial, 0);
const partialScheduled = rowAt(partial, 2);
const florida = rowAt(nhlTeamListSchema.parse(readBalldontlieFixture('nhl', 'teams.json')).data, 6);

describe('NHL playoffs league', () => {
  it('groups a real postseason\'s games into its 15 series, one per pair of teams, with no round counted from them', () => {
    const series = toPlayoffSeriesGames(postseason2024.map((game) => toNhlPlayoffGame(game, BALLDONTLIE_PATHS.nhl.games)));

    expect(series).toHaveLength(15);
  });
});

describe('toNhlPlayoffTeam', () => {
  it('keeps the team\'s id and full name, with its tricode, and its conference and division as the feed codes them', () => {
    expect(toNhlPlayoffTeam(florida, '/nhl/v1/teams')).toEqual({
      id: 7,
      name: 'Florida Panthers',
      abbreviation: 'FLA',
      conference: { providerCode: 'Eastern', divisionProviderCode: 'Atlantic' },
    });
  });

  it('refuses a team with no id or no full name, naming the field and the path', () => {
    expect(() => toNhlPlayoffTeam({ full_name: 'Florida Panthers' }, '/nhl/v1/teams')).toThrow(new BalldontlieContractError('/nhl/v1/teams', ['a team has no id']));
    expect(() => toNhlPlayoffTeam({ id: 7 }, '/nhl/v1/teams')).toThrow(new BalldontlieContractError('/nhl/v1/teams', ['team 7 has no full_name']));
  });
});

describe('isNhlFranchise', () => {
  it('keeps a team in a conference and leaves out one in none, as a folded or moved franchise is', () => {
    expect(isNhlFranchise(florida)).toBe(true);
    expect(isNhlFranchise({ ...florida, conference_name: null })).toBe(false);
    expect(isNhlFranchise({ ...florida, conference_name: '' })).toBe(false);
  });
});

describe('toNhlPlayoffGame', () => {
  it('starts a game at the feed\'s start time, not at midnight of its day, and reads its season, teams, state and score', () => {
    expect(toNhlPlayoffGame(partialFinal, BALLDONTLIE_PATHS.nhl.games)).toMatchObject({
      id: 2025030111,
      season: 2025,
      start: Date.parse('2026-04-18T23:00:00Z'),
      home: { id: 3, name: 'Carolina Hurricanes' },
      away: { id: 6, name: 'Ottawa Senators' },
      state: 'final',
      homeScore: 3,
      awayScore: 2,
    });
  });

  it('places a game on its day while the feed has no start time for it yet', () => {
    expect(rowAt(partial, 2).start_time_utc).toBeNull();
    expect(toNhlPlayoffGame(partialScheduled, BALLDONTLIE_PATHS.nhl.games).start).toBe(Date.UTC(2026, 3, 20));
    expect(toNhlPlayoffGame(without(partialFinal, 'start_time_utc'), BALLDONTLIE_PATHS.nhl.games).start).toBe(Date.UTC(2026, 3, 18));
  });

  it('refuses a game with neither a start time nor a day, naming its day', () => {
    expect(() => toNhlPlayoffGame(without(without(partialFinal, 'start_time_utc'), 'game_date'), BALLDONTLIE_PATHS.nhl.games))
      .toThrow(new BalldontlieContractError('/nhl/v1/games', ['game 2025030111 has no game_date']));
  });

  it('refuses a game whose start time is not an instant, naming the field, rather than guess its start', () => {
    expect(() => toNhlPlayoffGame({ ...partialFinal, start_time_utc: '7:00 PM ET' }, BALLDONTLIE_PATHS.nhl.games))
      .toThrow(new BalldontlieContractError('/nhl/v1/games', ['game 2025030111 has a start_time_utc that is no instant: 7:00 PM ET']));
  });

  it('reads a score the vendor sends as null, before the game starts, as no score', () => {
    expect(toNhlPlayoffGame(partialScheduled, BALLDONTLIE_PATHS.nhl.games)).toMatchObject({ state: 'scheduled', homeScore: null, awayScore: null });
    expect(toNhlPlayoffGame(without(without(partialScheduled, 'home_score'), 'away_score'), BALLDONTLIE_PATHS.nhl.games)).toMatchObject({ homeScore: null, awayScore: null });
  });

  it.each(['id', 'season', 'postseason', 'home_team', 'away_team'] as const)('refuses a game with no %s, naming it', (field) => {
    const game = without(partialFinal, field);
    const row = field === 'id' ? 'game (no id)' : 'game 2025030111';
    expect(() => toNhlPlayoffGame(game, BALLDONTLIE_PATHS.nhl.games)).toThrow(new BalldontlieContractError('/nhl/v1/games', [`${row} has no ${field}`]));
  });

  it('refuses a game whose side has no team id, naming the games path', () => {
    expect(() => toNhlPlayoffGame({ ...partialFinal, away_team: { full_name: 'Ottawa Senators' } }, BALLDONTLIE_PATHS.nhl.games))
      .toThrow(new BalldontlieContractError('/nhl/v1/games', ['a team has no id']));
  });

  it('gives each series one play with no code and its two teams, from Game 1 to its last game, so the events sync places it by the bracket match they hold and never by a counted round', () => {
    const event = toPlayoffsEvent(Sport.HOCKEY, '2024', { series: postseason2024.map((game) => toNhlPlayoffGame(game, BALLDONTLIE_PATHS.nhl.games)), playIn: [] });
    expect(event.providerSlots).toHaveLength(15);
    expect(event.providerSlots.every((play) => play.place === null && play.teams?.length === 2)).toBe(true);
    expect(event.providerSlots.at(-1)?.endsAt).toEqual(event.endDate);
  });

  it('makes a full postseason, sixteen teams to a Stanley Cup Final won four games to two, an event of 2025', () => {
    const event = toPlayoffsEvent(Sport.HOCKEY, '2024', { series: postseason2024.map((game) => toNhlPlayoffGame(game, BALLDONTLIE_PATHS.nhl.games)), playIn: [] });
    expect(event).toMatchObject({
      externalId: '2024',
      sport: Sport.HOCKEY,
      startDate: new Date('2025-04-19T23:00:00Z'),
      endDate: new Date('2025-06-14T23:00:00Z'),
    });
  });
});

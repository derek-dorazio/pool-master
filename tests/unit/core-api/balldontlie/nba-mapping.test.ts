import { StartPrecision } from '@poolmaster/shared/domain';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { nbaGameListSchema, nbaTeamListSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nba-contract';
import { toNbaPlayoffGame, toNbaPlayoffTeam } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nba-mapping';
import { toPlayInGames, toPlayoffSeriesGames, hasTeams } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/series-playoffs';
import { readRecordedResponse } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/**
 * The NBA normalizers' refusals: the vendor's document leaves every field but the state optional,
 * and a row missing one the playoffs cannot be placed or scored without is a contract error that
 * names the row and the field, not a game quietly dropped. The happy paths run in
 * nba-adapter.test.ts against the fixtures.
 */

const OKC = { id: 21, full_name: 'Oklahoma City Thunder', abbreviation: 'OKC', conference: 'West' as const, division: 'Northwest' as const };
const IND = { id: 12, full_name: 'Indiana Pacers', abbreviation: 'IND', conference: 'East' as const, division: 'Central' as const };
const GAME = {
  id: 18444001,
  date: '2025-06-05',
  datetime: '2025-06-06T00:30:00Z',
  season: 2024,
  postseason: true,
  status_state: CompetitionStatusState.FINAL,
  home_team_score: 110,
  visitor_team_score: 111,
  home_team: OKC,
  visitor_team: IND,
};

describe('NBA playoffs normalizers', () => {
  it('refuses a team with no name, naming the team and the path it came from', () => {
    expect(() => toNbaPlayoffTeam({ id: 21 }, '/nba/v1/teams')).toThrow('team 21 has no full_name');
  });

  it('refuses a game with no id, saying it has none', () => {
    expect(() => toNbaPlayoffGame({ ...GAME, id: undefined }, BALLDONTLIE_PATHS.nba.games)).toThrow('game (no id) has no id');
  });

  it('refuses a game with neither a tip-off nor a day, since it cannot be placed in the playoffs', () => {
    expect(() => toNbaPlayoffGame({ ...GAME, date: undefined, datetime: null }, BALLDONTLIE_PATHS.nba.games)).toThrow('game 18444001 has no date');
  });

  it('refuses a game that does not say whether it is a playoff game, rather than guessing', () => {
    expect(() => toNbaPlayoffGame({ ...GAME, postseason: undefined }, BALLDONTLIE_PATHS.nba.games)).toThrow('game 18444001 has no postseason');
  });

  it('starts a game at its tip-off with its time (DATE_TIME), and one the league has not timed yet on its day, marked a day only (DATE) so its time reads as missing', () => {
    expect(toNbaPlayoffGame(GAME, BALLDONTLIE_PATHS.nba.games)).toMatchObject({ start: Date.parse('2025-06-06T00:30:00Z'), startPrecision: StartPrecision.DATE_TIME });
    expect(toNbaPlayoffGame({ ...GAME, datetime: null }, BALLDONTLIE_PATHS.nba.games)).toMatchObject({ start: Date.parse('2025-06-05'), startPrecision: StartPrecision.DATE });
  });

  it('reads a Finals game the league lists before its teams are known as one with no teams (#3252), its id and tip-off kept, and refuses one naming one team only or none once under way', () => {
    const listedEarly = { ...GAME, home_team: undefined, visitor_team: undefined, status_state: CompetitionStatusState.SCHEDULED };
    expect(toNbaPlayoffGame(listedEarly, BALLDONTLIE_PATHS.nba.games)).toMatchObject({ id: 18444001, start: Date.parse('2025-06-06T00:30:00Z'), home: null, away: null });
    expect(() => toNbaPlayoffGame({ ...listedEarly, home_team: OKC }, BALLDONTLIE_PATHS.nba.games)).toThrow('game 18444001 has no visitor_team');
    expect(() => toNbaPlayoffGame({ ...GAME, home_team: undefined, visitor_team: undefined }, BALLDONTLIE_PATHS.nba.games)).toThrow('game 18444001 has no home_team');
  });

  it('reads a game with no score yet as having none, not 0-0', () => {
    expect(toNbaPlayoffGame({ ...GAME, home_team_score: undefined, visitor_team_score: undefined }, BALLDONTLIE_PATHS.nba.games)).toMatchObject({ homeScore: null, awayScore: null });
  });

  it('reads a teams list holding a defunct franchise with a blank conference and division without failing, every row a team, since a Season row is decided by its games, not by the list', () => {
    // The vendor's document gives both as enums, so this row breaks it and cannot be served by the
    // fake API; the live list is thought to hold such rows (ids above 30) and must not fail on them.
    const page = nbaTeamListSchema.parse({
      data: [
        OKC,
        { id: 37, conference: '', division: '', full_name: 'Chicago Stags', abbreviation: 'CHS' },
        { id: 38, full_name: 'Baltimore Bullets', abbreviation: 'BAL' },
        IND,
      ],
    });

    expect(page.data.map((team) => toNbaPlayoffTeam(team, BALLDONTLIE_PATHS.nba.teams).name)).toEqual(['Oklahoma City Thunder', 'Chicago Stags', 'Baltimore Bullets', 'Indiana Pacers']);
  });
});

describe('NBA games and teams as the live feed sends them (recorded, #2797)', () => {
  const gamesIn = (file: string) => nbaGameListSchema.parse(readRecordedResponse('nba', file)).data.map((game) => toNbaPlayoffGame(game, BALLDONTLIE_PATHS.nba.games)).filter(hasTeams);

  it('groups the recorded 2024 playoffs\' games into the 15 series of a full bracket', () => {
    expect(toPlayoffSeriesGames(gamesIn('recorded-games-2024-playoffs.json'))).toHaveLength(15);
  });

  it('reads the recorded play-in\'s six games as play-in games though the feed marks each postseason false, so no series filter may drop them', () => {
    const playIn = gamesIn('recorded-games-2024-play-in.json');
    expect(playIn.map((game) => game.postseason)).toEqual([false, false, false, false, false, false]);
    expect(toPlayInGames(playIn)).toHaveLength(6);
  });

  it('reads every row of the recorded teams list, defunct franchises included, which hold no game of a current Season and so get no Season row', () => {
    const teams = nbaTeamListSchema.parse(readRecordedResponse('nba', 'recorded-teams.json')).data;
    expect(teams.length).toBeGreaterThan(30);
    expect(teams.map((team) => toNbaPlayoffTeam(team, BALLDONTLIE_PATHS.nba.teams).name)).toEqual(teams.map((team) => team.full_name));
  });
});

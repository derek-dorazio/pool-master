/**
 * The NBA's playoffs from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's NBA shapes, and the two reads behind them. Each
 * round is a best of seven, one match of the bracket whose games' winners the GAME writer counts
 * (#1545). The games and teams endpoints name no paid tier in the vendor's document.
 */

import { ProviderSeasonType } from '@poolmaster/shared/domain';
import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import {
  NBA_CONFERENCES,
  NBA_PLAY_IN_SEASON_TYPE,
  NBA_PLAYOFFS_SEASON_TYPE,
  nbaGameListSchema,
  nbaTeamListSchema,
  type NbaGame,
  type NbaTeam,
} from './nba-contract';
import { type PlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';

/** A field the document leaves optional but without which a row cannot be placed or scored. */
function required<Value>(value: Value | undefined, path: string, row: string, field: string): Value {
  if (value === undefined) throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  return value;
}

export function toNbaPlayoffTeam(team: NbaTeam, path: string): PlayoffTeam {
  const id = required(team.id, path, 'a team', 'id');
  return {
    id,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference, team.division),
  };
}

/** The league's current teams from the teams list, leaving out any franchise in no conference now. */
export function toNbaPlayoffTeams(teams: readonly NbaTeam[]): PlayoffTeam[] {
  return teams
    .filter((team) => team.conference !== undefined && NBA_CONFERENCES.includes(team.conference))
    .map((team) => toNbaPlayoffTeam(team, BALLDONTLIE_PATHS.nba.teams));
}

export function toNbaPlayoffGame(game: NbaGame): PlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  // A game's tip-off, or its day where the league has not set the time yet. A day alone parses as
  // midnight UTC, so such a game sorts before that day's timed games. A day is enough for what reads
  // it: the event's first and last days, and which series starts last, the final starting days
  // after the last conference final.
  const start = game.datetime ?? required(game.date, BALLDONTLIE_PATHS.nba.games, row, 'date');
  return {
    id: required(game.id, BALLDONTLIE_PATHS.nba.games, row, 'id'),
    season: required(game.season, BALLDONTLIE_PATHS.nba.games, row, 'season'),
    postseason: required(game.postseason, BALLDONTLIE_PATHS.nba.games, row, 'postseason'),
    start: Date.parse(start),
    home: toNbaPlayoffTeam(required(game.home_team, BALLDONTLIE_PATHS.nba.games, row, 'home_team'), BALLDONTLIE_PATHS.nba.games),
    away: toNbaPlayoffTeam(required(game.visitor_team, BALLDONTLIE_PATHS.nba.games, row, 'visitor_team'), BALLDONTLIE_PATHS.nba.games),
    state: game.status_state,
    homeScore: game.home_team_score ?? null,
    awayScore: game.visitor_team_score ?? null,
  };
}

/**
 * The NBA's reads: a season's playoff games, its play-in games (#2369), and every team. Its feed
 * sends no seed: a root admin sets them (#2182).
 */
export function nbaPlayoffsSource(client: BalldontlieClient): PlayoffsSource {
  return {
    seasonTypeRequest: {
      param: 'season_type',
      list: false,
      spellings: [{ seasonType: ProviderSeasonType.POSTSEASON, value: NBA_PLAYOFFS_SEASON_TYPE }, { seasonType: ProviderSeasonType.PLAY_IN, value: NBA_PLAY_IN_SEASON_TYPE }],
    },
    games: async (season, filter) => (await client.getAllPages(BALLDONTLIE_PATHS.nba.games, { 'seasons[]': [season], ...filter }, nbaGameListSchema)).map(toNbaPlayoffGame),
    async teams() {
      const page = await client.get(BALLDONTLIE_PATHS.nba.teams, {}, nbaTeamListSchema);
      return toNbaPlayoffTeams(page.data);
    },
  };
}

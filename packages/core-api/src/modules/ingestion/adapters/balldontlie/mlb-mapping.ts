/**
 * MLB's postseason from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's MLB shapes, and the two reads behind them. Twelve
 * teams play a best-of-three Wild Card Series, a best-of-five Division Series and best-of-seven
 * League Championship and World Series; each series is one match of the bracket whose games'
 * winners the GAME writer counts (#1545). The four top seeds' byes are no series. The games and
 * teams endpoints name no paid tier in the vendor's document.
 *
 * An MLB season is the calendar year, and its postseason is played in October of the same year.
 */

import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import { MLB_LEAGUES, mlbGameListSchema, mlbTeamListSchema, type MlbGame, type MlbTeam } from './mlb-contract';
import { type PlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';
import { POSTSEASON_FLAG_REQUEST } from './provider-slot-places';

/** A field the document leaves optional but without which a row cannot be placed or scored. */
function required<Value>(value: Value | undefined, path: string, row: string, field: string): Value {
  if (value === undefined) throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  return value;
}

export function toMlbPlayoffTeam(team: MlbTeam, path: string): PlayoffTeam {
  const id = required(team.id, path, 'a team', 'id');
  return {
    id,
    name: required(team.display_name, path, `team ${String(id)}`, 'display_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.league, team.division),
  };
}

export function toMlbPlayoffGame(game: MlbGame): PlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  return {
    id: required(game.id, BALLDONTLIE_PATHS.mlb.games, row, 'id'),
    season: required(game.season, BALLDONTLIE_PATHS.mlb.games, row, 'season'),
    postseason: required(game.postseason, BALLDONTLIE_PATHS.mlb.games, row, 'postseason'),
    start: Date.parse(required(game.date, BALLDONTLIE_PATHS.mlb.games, row, 'date')),
    home: toMlbPlayoffTeam(required(game.home_team, BALLDONTLIE_PATHS.mlb.games, row, 'home_team'), BALLDONTLIE_PATHS.mlb.games),
    away: toMlbPlayoffTeam(required(game.away_team, BALLDONTLIE_PATHS.mlb.games, row, 'away_team'), BALLDONTLIE_PATHS.mlb.games),
    state: game.status_state,
    // A side's runs are its score; the vendor sends no line before the first pitch.
    homeScore: game.home_team_data?.runs ?? null,
    awayScore: game.away_team_data?.runs ?? null,
  };
}

/** Whether a team is an MLB club, in the American or the National League. */
export function isMlbClub(team: MlbTeam): boolean {
  return team.league !== undefined && MLB_LEAGUES.includes(team.league);
}

/**
 * MLB's two reads: a season's games of the season types its slot mappings name, asked for by the
 * `postseason` flag (#2442), and every club (the teams list's others left out).
 */
export function mlbPostseasonSource(client: BalldontlieClient): PlayoffsSource {
  return {
    seasonTypeRequest: POSTSEASON_FLAG_REQUEST,
    async games(season, filter) {
      const games = await client.getAllPages(BALLDONTLIE_PATHS.mlb.games, { 'seasons[]': [season], ...filter }, mlbGameListSchema);
      return games.map(toMlbPlayoffGame);
    },
    async teams() {
      const page = await client.get(BALLDONTLIE_PATHS.mlb.teams, {}, mlbTeamListSchema);
      return page.data.filter(isMlbClub).map((team) => toMlbPlayoffTeam(team, BALLDONTLIE_PATHS.mlb.teams));
    },
  };
}

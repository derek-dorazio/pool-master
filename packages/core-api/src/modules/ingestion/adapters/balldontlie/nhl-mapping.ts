/**
 * The NHL's playoffs from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's NHL shapes, and the two reads behind them. Each
 * round is a best of seven, one match of the bracket whose games' winners the GAME writer counts
 * (#1545). The games and teams endpoints name no paid tier in the vendor's document.
 *
 * The vendor numbers an NHL season by the year it starts ("2026 for 2026-27"), so the 2025
 * season's playoffs run from April into June 2026.
 */

import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import { nhlGameListSchema, nhlTeamListSchema, type NhlGame, type NhlTeam } from './nhl-contract';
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

export function toNhlPlayoffTeam(team: NhlTeam, path: string): PlayoffTeam {
  const id = required(team.id, path, 'a team', 'id');
  return {
    id,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.tricode ? { abbreviation: team.tricode } : {}),
    ...teamConference(team.conference_name, team.division_name),
  };
}

/**
 * A game placed on its day (`game_date`). Its start time, `start_time_utc`, is a string whose
 * format the document leaves open, so it is not read: the day is all an event's dates need.
 */
export function toNhlPlayoffGame(game: NhlGame): PlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  return {
    id: required(game.id, BALLDONTLIE_PATHS.nhl.games, row, 'id'),
    season: required(game.season, BALLDONTLIE_PATHS.nhl.games, row, 'season'),
    postseason: required(game.postseason, BALLDONTLIE_PATHS.nhl.games, row, 'postseason'),
    start: Date.parse(required(game.game_date, BALLDONTLIE_PATHS.nhl.games, row, 'game_date')),
    home: toNhlPlayoffTeam(required(game.home_team, BALLDONTLIE_PATHS.nhl.games, row, 'home_team'), BALLDONTLIE_PATHS.nhl.games),
    away: toNhlPlayoffTeam(required(game.away_team, BALLDONTLIE_PATHS.nhl.games, row, 'away_team'), BALLDONTLIE_PATHS.nhl.games),
    state: game.status_state,
    homeScore: game.home_score ?? null,
    awayScore: game.away_score ?? null,
  };
}

/**
 * Whether a team is a current franchise. The document leaves a team's conference nullable, as
 * it is for a franchise that has folded or moved (the vendor keeps such teams in its list), and
 * a team in no conference plays in no playoffs.
 */
export function isNhlFranchise(team: NhlTeam): boolean {
  return Boolean(team.conference_name);
}

/**
 * The NHL's reads: a season's games of the season types its slot mappings name, asked for by the
 * `postseason` flag (#2442), and every current franchise. Its feed sends no seed: a root admin sets
 * them (#2182).
 */
export function nhlPlayoffsSource(client: BalldontlieClient): PlayoffsSource {
  return {
    seasonTypeRequest: POSTSEASON_FLAG_REQUEST,
    async games(season, filter) {
      const games = await client.getAllPages(BALLDONTLIE_PATHS.nhl.games, { seasons: [season], ...filter }, nhlGameListSchema);
      return games.map(toNhlPlayoffGame);
    },
    async teams() {
      const teams = await client.getAllPages(BALLDONTLIE_PATHS.nhl.teams, {}, nhlTeamListSchema);
      return teams.filter(isNhlFranchise).map((team) => toNhlPlayoffTeam(team, BALLDONTLIE_PATHS.nhl.teams));
    },
  };
}

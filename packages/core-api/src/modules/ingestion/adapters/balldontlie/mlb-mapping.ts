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
import { MLB_LEAGUES, mlbGameListSchema, mlbPlayerListSchema, mlbTeamListSchema, type MlbGame, type MlbTeam } from './mlb-contract';
import { listedPlayoffGame, type ListedPlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource, SeriesLeaguePaths } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { listedTeamsOf, statusHasStarted } from './competition-status';
import { POSTSEASON_FLAG_REQUEST } from './provider-slot-places';
import { readEachRow } from './vendor-row';
import { readRoster } from './roster-read';
import { StartPrecision } from '@poolmaster/shared/domain';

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

/** A game with both its teams, or none while the league lists it before they are known (#3252). */
export function toMlbPlayoffGame(game: MlbGame, path: string): ListedPlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  const teams = listedTeamsOf(game.home_team, game.away_team, { path, game: row, homeField: 'home_team', awayField: 'away_team' }, statusHasStarted(game.status_state));
  return listedPlayoffGame({
    id: required(game.id, path, row, 'id'),
    season: required(game.season, path, row, 'season'),
    postseason: required(game.postseason, path, row, 'postseason'),
    start: Date.parse(required(game.date, path, row, 'date')),
    startPrecision: StartPrecision.DATE_TIME,
    state: game.status_state,
    // A side's runs are its score; the vendor sends no line before the first pitch.
    homeScore: game.home_team_data?.runs ?? null,
    awayScore: game.away_team_data?.runs ?? null,
  }, teams === null ? null : { home: toMlbPlayoffTeam(teams.home, path), away: toMlbPlayoffTeam(teams.away, path) });
}

/** Whether a team is an MLB club, in the American or the National League. */
export function isMlbClub(team: MlbTeam): boolean {
  return team.league !== undefined && MLB_LEAGUES.includes(team.league);
}

/**
 * MLB's reads: a season's games of the season types its slot mappings name, asked for by the
 * `postseason` flag (#2442), every club (the teams list's others left out), and its active players (#2777).
 */
export function mlbPostseasonSource(client: BalldontlieClient, paths: SeriesLeaguePaths & { readonly activePlayers: string }): PlayoffsSource {
  return {
    seasonTypeRequest: POSTSEASON_FLAG_REQUEST,
    dateRequest: { kind: 'DATES', param: 'dates[]' },
    games: async (season, filter) => readEachRow(
      await client.getAllRows(paths.games, { 'seasons[]': [season], ...filter }, mlbGameListSchema.shape.data.element),
      (game) => toMlbPlayoffGame(game, paths.games),
    ),
    async teams() {
      const { rows, unread } = await client.getRows(paths.teams, {}, mlbTeamListSchema.shape.data.element);
      return readEachRow({ rows: rows.filter(isMlbClub), unread }, (team) => toMlbPlayoffTeam(team, paths.teams));
    },
    // The vendor states an MLB player's position code in `position`, and a club's full name in `display_name`.
    roster: () => readRoster(client, paths.activePlayers, {}, mlbPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.display_name },
    })),
  };
}

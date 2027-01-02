/**
 * The NBA's playoffs from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's NBA shapes, and the two reads behind them. Each
 * round is a best of seven, one match of the bracket whose games' winners the GAME writer counts
 * (#1545). The games and teams endpoints name no paid tier in the vendor's document.
 */

import { ProviderSeasonType, StartPrecision } from '@poolmaster/shared/domain';
import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import {
  NBA_PLAY_IN_SEASON_TYPE,
  NBA_PLAYOFFS_SEASON_TYPE,
  NBA_REGULAR_SEASON_TYPE,
  nbaGameListSchema,
  nbaPlayerListSchema,
  nbaTeamListSchema,
  type NbaGame,
  type NbaTeam,
} from './nba-contract';
import { START_END_DATE_REQUEST } from './provider-slot-places';
import { readEachRow } from './vendor-row';
import { readRoster } from './roster-read';
import { listedPlayoffGame, type ListedPlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource, SeriesLeaguePaths } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { listedTeamsOf, statusHasStarted } from './competition-status';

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

/**
 * Every team of the teams list, defunct franchises included (#2907): who plays a Season is the
 * Season's games, never the list, so none is left out here by its conference.
 */
export function toNbaPlayoffTeams(teams: readonly NbaTeam[], path: string): PlayoffTeam[] {
  return teams.map((team) => toNbaPlayoffTeam(team, path));
}

/** A game with both its teams, or none while the league lists it before they are known (#3252). */
export function toNbaPlayoffGame(game: NbaGame, path: string): ListedPlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  const teams = listedTeamsOf(game.home_team, game.visitor_team, { path, game: row, homeField: 'home_team', awayField: 'visitor_team' }, statusHasStarted(game.status_state));
  // A game's tip-off, or its day where the league has not set the time yet. A day alone parses as
  // midnight UTC, so such a game sorts before that day's timed games. A day is enough for what reads
  // it: the event's first and last days, and which series starts last, the final starting days
  // after the last conference final.
  const start = game.datetime ?? required(game.date, path, row, 'date');
  return listedPlayoffGame({
    id: required(game.id, path, row, 'id'),
    season: required(game.season, path, row, 'season'),
    postseason: required(game.postseason, path, row, 'postseason'),
    start: Date.parse(start),
    // `datetime` is the tip-off; `date` alone is a day the league has not timed yet (#3068).
    startPrecision: game.datetime ? StartPrecision.DATE_TIME : StartPrecision.DATE,
    state: game.status_state,
    homeScore: game.home_team_score ?? null,
    awayScore: game.visitor_team_score ?? null,
  }, teams === null ? null : { home: toNbaPlayoffTeam(teams.home, path), away: toNbaPlayoffTeam(teams.away, path) });
}

/**
 * The NBA's reads: a season's playoff games, its play-in games (#2369), every team, and its active
 * players (#2777). Its feed sends no seed: a root admin sets them (#2182).
 */
export function nbaPlayoffsSource(client: BalldontlieClient, paths: SeriesLeaguePaths & { readonly activePlayers: string }): PlayoffsSource {
  return {
    seasonTypeRequest: {
      param: 'season_type',
      list: false,
      spellings: [
        { seasonType: ProviderSeasonType.REGULAR_SEASON, value: NBA_REGULAR_SEASON_TYPE },
        { seasonType: ProviderSeasonType.POSTSEASON, value: NBA_PLAYOFFS_SEASON_TYPE },
        { seasonType: ProviderSeasonType.PLAY_IN, value: NBA_PLAY_IN_SEASON_TYPE },
      ],
    },
    dateRequest: START_END_DATE_REQUEST,
    games: async (season, filter) => readEachRow(
      await client.getAllRows(paths.games, { 'seasons[]': [season], ...filter }, nbaGameListSchema.shape.data.element),
      (game) => toNbaPlayoffGame(game, paths.games),
    ),
    async teams() {
      const page = await client.get(paths.teams, {}, nbaTeamListSchema);
      return toNbaPlayoffTeams(page.data, paths.teams);
    },
    // The vendor states an NBA player's position code in `position`.
    roster: () => readRoster(client, paths.activePlayers, {}, nbaPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.full_name },
    })),
  };
}

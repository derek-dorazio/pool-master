/**
 * The NHL's playoffs from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's NHL shapes, and the two reads behind them. Each
 * round is a best of seven, one match of the bracket whose games' winners the GAME writer counts
 * (#1545). The games and teams endpoints name no paid tier in the vendor's document. The roster is
 * read from the players endpoint asked for the season (#2777).
 *
 * The vendor numbers an NHL season by the year it starts ("2026 for 2026-27"), so the 2025
 * season's playoffs run from April into June 2026.
 */

import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import { nhlGameListSchema, nhlPlayerListSchema, nhlStartInstantSchema, nhlTeamListSchema, type NhlGame, type NhlPlayer, type NhlTeam } from './nhl-contract';
import { readEachRow } from './vendor-row';
import { readRoster, type VendorRosterRow } from './roster-read';
import { listedPlayoffGame, type ListedPlayoffGame, type PlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource, SeriesLeaguePaths } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { listedTeamsOf, statusHasStarted } from './competition-status';
import { POSTSEASON_FLAG_REQUEST } from './provider-slot-places';
import { StartPrecision, soleItem } from '@poolmaster/shared/domain';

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
 * A game's start: the feed's `start_time_utc`, an instant (#2779), or its day (`game_date`, which
 * parses as midnight UTC) while the league has not set the time. A start time that is no instant
 * is refused rather than guessed. Until the time arrives (a later playoff game, say) the game still
 * reads early: midnight UTC is the evening before in North America, so its slot and pick cutoff sit
 * up to a day before the real start. That errs on the safe side (picks lock early, never late) and
 * is not this fix coming undone; the next sync after the league sets the time moves it.
 */
function nhlGameStart(game: NhlGame, path: string, row: string): Pick<PlayoffGame, 'start' | 'startPrecision'> {
  const time = game.start_time_utc;
  // `game_date` alone is a day the league has not timed yet (#3068).
  if (time === null || time === undefined) return { start: Date.parse(required(game.game_date, path, row, 'game_date')), startPrecision: StartPrecision.DATE };
  if (!nhlStartInstantSchema.safeParse(time).success) throw new BalldontlieContractError(path, [`${row} has a start_time_utc that is no instant: ${time}`]);
  return { start: Date.parse(time), startPrecision: StartPrecision.DATE_TIME };
}

/** A game with both its teams, or none while the league lists it before they are known (#3252). */
export function toNhlPlayoffGame(game: NhlGame, path: string): ListedPlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  const teams = listedTeamsOf(game.home_team, game.away_team, { path, game: row, homeField: 'home_team', awayField: 'away_team' }, statusHasStarted(game.status_state));
  return listedPlayoffGame({
    id: required(game.id, path, row, 'id'),
    season: required(game.season, path, row, 'season'),
    postseason: required(game.postseason, path, row, 'postseason'),
    ...nhlGameStart(game, path, row),
    state: game.status_state,
    homeScore: game.home_score ?? null,
    awayScore: game.away_score ?? null,
  }, teams === null ? null : { home: toNhlPlayoffTeam(teams.home, path), away: toNhlPlayoffTeam(teams.away, path) });
}


/**
 * The NHL's reads: a season's games of the season types its slot mappings name, asked for by the
 * `postseason` flag (#2442), and every team its list holds (a Season row comes only from its games, #2907). Its feed sends no seed: a root admin sets
 * them (#2182).
 */
/**
 * An NHL player as a roster row (#2777). The vendor has no active players list: its season list names
 * every team the player played for in the season, each with only that season, no date and no current
 * marker. A player on one team that season is on it; a player on several has no team stated, since
 * list order is not a fact (Derek, 12-09), and the roster sync leaves them off with a warning. The
 * vendor states the position code in `position_code`.
 */
function toNhlRosterRow(player: NhlPlayer, season: number): VendorRosterRow {
  const teams = new Map((player.teams ?? [])
    .filter((team) => team.id !== undefined && team.season === season)
    .map((team) => [team.id, team]));
  const only = soleItem([...teams.values()]);
  return {
    id: player.id,
    firstName: player.first_name,
    lastName: player.last_name,
    positionCode: player.position_code,
    team: only === undefined ? undefined : { id: only.id, name: only.full_name },
    ...(teams.size > 1 && { teamsUnstated: true }),
  };
}

export function nhlPlayoffsSource(client: BalldontlieClient, paths: SeriesLeaguePaths & { readonly players: string }): PlayoffsSource {
  return {
    seasonTypeRequest: POSTSEASON_FLAG_REQUEST,
    dateRequest: { kind: 'DATES', param: 'dates' },
    games: async (season, filter) => readEachRow(
      await client.getAllRows(paths.games, { seasons: [season], ...filter }, nhlGameListSchema.shape.data.element),
      (game) => toNhlPlayoffGame(game, paths.games),
    ),
    async teams() {
      return readEachRow(await client.getAllRows(paths.teams, {}, nhlTeamListSchema.shape.data.element), (team) => toNhlPlayoffTeam(team, paths.teams));
    },
    // Unfiltered, the season list names every team of a player's career, so nearly every veteran
    // would come back with no team stated: a read with no Season is refused, never sent.
    async roster(season) {
      if (season === undefined) throw new BalldontlieContractError(paths.players, ['a season players list needs the Season it is read for']);
      return readRoster(client, paths.players, { seasons: [season] }, nhlPlayerListSchema, (player) => toNhlRosterRow(player, season));
    },
  };
}

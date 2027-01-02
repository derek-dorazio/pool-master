/**
 * The WNBA's playoffs from BALLDONTLIE (#1496): the league as the shared series-playoffs mapping
 * needs it, the normalizers from the vendor's WNBA shapes, and the two reads behind them. Eight
 * teams play a best-of-three First Round, best-of-five Semifinals and best-of-seven WNBA Finals;
 * each series is one match of the bracket whose games' winners the GAME writer counts (#1545).
 * The games and teams endpoints name no paid tier in the vendor's document.
 *
 * A WNBA season is the calendar year, and its playoffs are played in September and October.
 * The games endpoint filters by season but documents no value of its `season_type` filter and
 * no `postseason` filter, so a season's games are all read (about three pages) and the shared
 * reader keeps the playoffs by each game's `postseason` flag.
 */

import { BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import { START_END_DATE_REQUEST } from './provider-slot-places';
import { readEachRow } from './vendor-row';
import { readRoster } from './roster-read';
import { wnbaGameListSchema, wnbaPlayerListSchema, wnbaStandingListSchema, wnbaTeamListSchema, type WnbaGame, type WnbaStanding, type WnbaTeam } from './wnba-contract';
import { participantFeedId } from './participant-feed-id';
import { listedPlayoffGame, type ListedPlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource, SeriesLeaguePaths } from './series-playoffs-reader';
import { teamConference } from './team-conference';
import { listedTeamsOf, statusHasStarted } from './competition-status';
import { StartPrecision } from '@poolmaster/shared/domain';

/** A field the document leaves optional but without which a row cannot be placed or scored. */
function required<Value>(value: Value | undefined, path: string, row: string, field: string): Value {
  if (value === undefined) throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  return value;
}

export function toWnbaPlayoffTeam(team: WnbaTeam, path: string): PlayoffTeam {
  const id = required(team.id, path, 'a team', 'id');
  return {
    id,
    name: required(team.full_name, path, `team ${String(id)}`, 'full_name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    ...teamConference(team.conference),
  };
}

/** A game with both its teams, or none while the league lists it before they are known (#3252). */
export function toWnbaPlayoffGame(game: WnbaGame, path: string): ListedPlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  const teams = listedTeamsOf(game.home_team, game.visitor_team, { path, game: row, homeField: 'home_team', awayField: 'visitor_team' }, statusHasStarted(game.status_state));
  return listedPlayoffGame({
    id: required(game.id, path, row, 'id'),
    season: required(game.season, path, row, 'season'),
    // A game that does not say whether it is a playoff game cannot be placed.
    postseason: required(game.postseason, path, row, 'postseason'),
    start: Date.parse(required(game.date, path, row, 'date')),
    startPrecision: StartPrecision.DATE_TIME,
    state: game.status_state,
    homeScore: game.home_score ?? null,
    awayScore: game.away_score ?? null,
  }, teams === null ? null : { home: toWnbaPlayoffTeam(teams.home, path), away: toWnbaPlayoffTeam(teams.away, path) });
}


/**
 * Each playoff team's seed as the feed sends it (`playoff_seed`), by the team's feed id; a team the
 * standings seed nowhere is left out. The eight seeds run 1 to 8 across the league.
 */
export function toWnbaSeeds(standings: readonly WnbaStanding[]): ReadonlyMap<string, number> {
  return new Map(standings.flatMap((standing) => {
    const id = standing.team?.id;
    const seed = standing.playoff_seed;
    return id === undefined || seed === undefined ? [] : [[participantFeedId(id), seed] as const];
  }));
}

/** The WNBA's reads: a season's games, of which the reader keeps the playoffs, every team its list holds (a Season row comes only from its games, #2907), the season's playoff seeds, and its active players (#2777). */
export function wnbaPlayoffsSource(client: BalldontlieClient, paths: SeriesLeaguePaths & { readonly standings: string; readonly activePlayers: string }): PlayoffsSource {
  return {
    dateRequest: START_END_DATE_REQUEST,
    games: async (season, filter) => readEachRow(
      await client.getAllRows(paths.games, { 'seasons[]': [season], ...filter }, wnbaGameListSchema.shape.data.element),
      (game) => toWnbaPlayoffGame(game, paths.games),
    ),
    async teams() {
      return readEachRow(await client.getRows(paths.teams, {}, wnbaTeamListSchema.shape.data.element), (team) => toWnbaPlayoffTeam(team, paths.teams));
    },
    async seeds(season) {
      const page = await client.get(paths.standings, { season }, wnbaStandingListSchema);
      return toWnbaSeeds(page.data);
    },
    // The vendor states a WNBA player's position code in `position_abbreviation` (`position` spells it out).
    roster: () => readRoster(client, paths.activePlayers, {}, wnbaPlayerListSchema, (player) => ({
      id: player.id,
      firstName: player.first_name,
      lastName: player.last_name,
      positionCode: player.position_abbreviation,
      team: player.team === undefined ? undefined : { id: player.team.id, name: player.team.full_name },
    })),
  };
}

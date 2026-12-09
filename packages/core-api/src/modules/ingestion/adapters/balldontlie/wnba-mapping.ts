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
import { readRoster } from './roster-read';
import { wnbaGameListSchema, wnbaPlayerListSchema, wnbaStandingListSchema, wnbaTeamListSchema, type WnbaGame, type WnbaStanding, type WnbaTeam } from './wnba-contract';
import { participantFeedId } from './participant-feed-id';
import { type PlayoffGame, type PlayoffTeam } from './series-playoffs';
import type { PlayoffsSource, SeriesLeaguePaths } from './series-playoffs-reader';
import { teamConference } from './team-conference';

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

export function toWnbaPlayoffGame(game: WnbaGame, path: string): PlayoffGame {
  const row = `game ${game.id === undefined ? '(no id)' : String(game.id)}`;
  return {
    id: required(game.id, path, row, 'id'),
    season: required(game.season, path, row, 'season'),
    // A game that does not say whether it is a playoff game cannot be placed.
    postseason: required(game.postseason, path, row, 'postseason'),
    start: Date.parse(required(game.date, path, row, 'date')),
    home: toWnbaPlayoffTeam(required(game.home_team, path, row, 'home_team'), path),
    away: toWnbaPlayoffTeam(required(game.visitor_team, path, row, 'visitor_team'), path),
    state: game.status_state,
    homeScore: game.home_score ?? null,
    awayScore: game.away_score ?? null,
  };
}

/**
 * Whether a team is a current franchise. The document gives a team's conference as any string
 * and lists none of its values, so a team with none, as a folded franchise the vendor keeps may
 * have, is left out: a team in no conference plays in no playoffs.
 */
export function isWnbaFranchise(team: WnbaTeam): boolean {
  return Boolean(team.conference);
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

/** The WNBA's reads: a season's games, of which the reader keeps the playoffs, every current franchise, the season's playoff seeds, and its active players (#2777). */
export function wnbaPlayoffsSource(client: BalldontlieClient, paths: SeriesLeaguePaths & { readonly standings: string; readonly activePlayers: string }): PlayoffsSource {
  return {
    dateRequest: START_END_DATE_REQUEST,
    async games(season, filter) {
      const games = await client.getAllPages(paths.games, { 'seasons[]': [season], ...filter }, wnbaGameListSchema);
      return games.map((game) => toWnbaPlayoffGame(game, paths.games));
    },
    async teams() {
      const page = await client.get(paths.teams, {}, wnbaTeamListSchema);
      return page.data.filter(isWnbaFranchise).map((team) => toWnbaPlayoffTeam(team, paths.teams));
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

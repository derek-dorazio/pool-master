/**
 * The BALLDONTLIE responses recorded verbatim as the adapter's test inputs (#2797), each with the
 * request that fetched it and the schema a sync parses it with. `npm run balldontlie:record` fetches
 * them into tests/fixtures/balldontlie; the weekly drift check fetches them again and compares
 * each one's shape with the committed file's.
 *
 * Every request names a finished past season, so a recording stays the same from week to week and
 * only a change at the vendor shows up. Only the endpoints the free plan answers are here; the paid
 * ones wait for a paid key (tests/fixtures/balldontlie/README.md lists them).
 */

import { z } from 'zod';
import { BALLDONTLIE_PATHS } from '../src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import type { BalldontlieQuery } from '../src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { NFL_GAMES_ENDPOINT, nflPlayerListSchema, nflTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/nfl-contract';
import { nbaGameListSchema, nbaPlayerListSchema, nbaTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/nba-contract';
import { mlbGameListSchema, mlbPlayerListSchema, mlbTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/mlb-contract';
import { wnbaGameListSchema, wnbaPlayerListSchema, wnbaTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/wnba-contract';
import { pgaPlayerListSchema, pgaTournamentListSchema } from '../src/modules/ingestion/adapters/balldontlie/pga-contract';
import { ncaafPlayerListSchema, ncaafTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/ncaaf-contract';
import { ncaaPlayerListSchema } from '../src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { nhlPlayerListSchema } from '../src/modules/ingestion/adapters/balldontlie/nhl-contract';
import { soccerRosterListSchema, soccerTeamListSchema } from '../src/modules/ingestion/adapters/balldontlie/soccer-contract';

/** One recorded response: where it is kept, how it was asked for, and how a sync reads it. */
export interface BalldontlieRecording {
  /** The file under tests/fixtures/balldontlie, `<league>/recorded-<what>.json`. */
  file: string;
  path: string;
  query: BalldontlieQuery;
  /** The schema a sync parses this response with. */
  schema: z.ZodType;
  /**
   * The fields, by name, whose values are vendor codes: a new value is drift, as a new field is.
   * A code field a mapping starts to read is added here, or the drift check cannot see it change.
   */
  codes: readonly string[];
  /** What the rows cover, for the reader of the file. */
  covers: string;
}

const GAME_CODES = ['status', 'status_state', 'postseason', 'season_type'] as const;
const TEAM_CODES = ['conference', 'division', 'league'] as const;

export const BALLDONTLIE_RECORDINGS: readonly BalldontlieRecording[] = [
  {
    file: 'nfl/recorded-games-2025-postseason.json',
    path: BALLDONTLIE_PATHS.nfl.games,
    query: { 'seasons[]': [2025], 'season_types[]': [3], per_page: 100 },
    schema: z.object({ data: z.array(NFL_GAMES_ENDPOINT.schema) }),
    codes: GAME_CODES,
    covers: 'the whole 2025 postseason: 13 finals, two of them in overtime, and scoreless quarters sent as null',
  },
  {
    file: 'nfl/recorded-teams.json',
    path: BALLDONTLIE_PATHS.nfl.teams,
    query: {},
    schema: nflTeamListSchema,
    codes: TEAM_CODES,
    covers: 'every team',
  },
  {
    file: 'nba/recorded-games-2024-playoffs.json',
    path: BALLDONTLIE_PATHS.nba.games,
    query: { 'seasons[]': [2024], season_type: 'playoffs', per_page: 100 },
    schema: nbaGameListSchema,
    codes: GAME_CODES,
    covers: 'the whole 2024 playoffs (played in 2025), every series to the Finals',
  },
  {
    file: 'nba/recorded-games-2024-play-in.json',
    path: BALLDONTLIE_PATHS.nba.games,
    query: { 'seasons[]': [2024], season_type: 'playin', per_page: 100 },
    schema: nbaGameListSchema,
    codes: GAME_CODES,
    covers: 'the 2024 season\'s six play-in games, which the feed marks postseason false',
  },
  {
    file: 'nba/recorded-teams.json',
    path: BALLDONTLIE_PATHS.nba.teams,
    query: {},
    schema: nbaTeamListSchema,
    codes: TEAM_CODES,
    covers: 'every team, defunct franchises included',
  },
  {
    file: 'mlb/recorded-games-2025-postseason.json',
    path: BALLDONTLIE_PATHS.mlb.games,
    query: { 'seasons[]': [2025], postseason: true, per_page: 100 },
    schema: mlbGameListSchema,
    codes: GAME_CODES,
    covers: 'the whole 2025 postseason, the Wild Card Series to the World Series, extra-inning games included',
  },
  {
    file: 'mlb/recorded-teams.json',
    path: BALLDONTLIE_PATHS.mlb.teams,
    query: {},
    schema: mlbTeamListSchema,
    codes: TEAM_CODES,
    covers: 'every team',
  },
  {
    file: 'wnba/recorded-games-2025-playoffs.json',
    path: BALLDONTLIE_PATHS.wnba.games,
    // The games endpoint takes no playoffs filter (a postseason value is ignored), so the playoffs' days are asked for.
    query: { 'seasons[]': [2025], start_date: '2025-09-14', end_date: '2025-10-11', per_page: 100 },
    schema: wnbaGameListSchema,
    codes: GAME_CODES,
    covers: 'the 2025 playoffs\' days, first round to the Finals',
  },
  {
    file: 'wnba/recorded-teams.json',
    path: BALLDONTLIE_PATHS.wnba.teams,
    query: {},
    schema: wnbaTeamListSchema,
    codes: TEAM_CODES,
    covers: 'every team',
  },
  {
    file: 'pga/recorded-tournaments-2025.json',
    path: BALLDONTLIE_PATHS.pga.tournaments,
    query: { season: 2025, include_format: true, per_page: 100 },
    schema: pgaTournamentListSchema,
    codes: ['status', 'status_state', 'format_type'],
    covers: 'the whole 2025 season\'s tournaments, all completed',
  },
  {
    file: 'pga/recorded-players.json',
    path: BALLDONTLIE_PATHS.pga.players,
    query: { active: true, per_page: 25 },
    schema: pgaPlayerListSchema,
    codes: [],
    covers: 'the first page of active players, as the players read asks for them',
  },
  // The free plan refuses each league's active players list (the roster read), so its first page
  // of every player, the same player object, is what holds the position codes the roster maps
  // (#2930). Not a season's, so a re-recording may list other players.
  {
    file: 'ncaab/recorded-players.json',
    path: '/ncaab/v1/players',
    query: { per_page: 100 },
    schema: ncaaPlayerListSchema,
    codes: ['position'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'ncaaw/recorded-players.json',
    path: '/ncaaw/v1/players',
    query: { per_page: 100 },
    schema: ncaaPlayerListSchema,
    codes: ['position'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'ncaaf/recorded-players.json',
    path: '/ncaaf/v1/players',
    query: { per_page: 100 },
    schema: ncaafPlayerListSchema,
    codes: ['position_abbreviation'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'nfl/recorded-players.json',
    path: '/nfl/v1/players',
    query: { per_page: 100 },
    schema: nflPlayerListSchema,
    codes: ['position_abbreviation'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'nba/recorded-players.json',
    path: '/nba/v1/players',
    query: { per_page: 100 },
    schema: nbaPlayerListSchema,
    codes: ['position'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'wnba/recorded-players.json',
    path: '/wnba/v1/players',
    query: { per_page: 100 },
    schema: wnbaPlayerListSchema,
    codes: ['position_abbreviation'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'mlb/recorded-players.json',
    path: '/mlb/v1/players',
    query: { per_page: 100 },
    schema: mlbPlayerListSchema,
    codes: ['position'],
    covers: 'the first page of players, as the active players list sends each',
  },
  {
    file: 'nhl/recorded-players.json',
    path: BALLDONTLIE_PATHS.nhl.players,
    query: { per_page: 100 },
    schema: nhlPlayerListSchema,
    codes: ['position_code'],
    covers: 'the first page of players, as the players list sends each',
  },
  {
    file: 'ncaaf/recorded-teams.json',
    path: BALLDONTLIE_PATHS.ncaaf.teams,
    query: {},
    schema: ncaafTeamListSchema,
    codes: ['conference'],
    covers: 'every team',
  },
  {
    file: 'epl/recorded-teams-2025.json',
    path: BALLDONTLIE_PATHS.epl.teams,
    query: { season: 2025 },
    schema: soccerTeamListSchema,
    codes: [],
    covers: 'the 2025 season\'s twenty teams',
  },
  {
    file: 'mls/recorded-teams-2025.json',
    path: BALLDONTLIE_PATHS.mls.teams,
    query: { season: 2025 },
    schema: soccerTeamListSchema,
    codes: [],
    covers: 'the 2025 season\'s thirty clubs',
  },
  {
    file: 'mls/recorded-rosters-2025.json',
    path: BALLDONTLIE_PATHS.mls.rosters,
    query: { team_id: 497077, season: 2025 },
    schema: soccerRosterListSchema,
    codes: ['position_abbreviation'],
    covers: 'San Diego FC\'s 2025 roster, every position code the endpoint sends',
  },
  {
    file: 'epl/recorded-rosters-2025.json',
    path: BALLDONTLIE_PATHS.epl.rosters,
    query: { team_id: 2, season: 2025 },
    schema: soccerRosterListSchema,
    codes: ['position_abbreviation'],
    covers: 'Arsenal\'s 2025 roster, with a player no longer active',
  },
];

/** A recording's query as the vendor receives it: an array is sent once per item, under its key. */
export function recordingQueryString(query: BalldontlieQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, String(item));
  }
  return params.toString();
}

/** A recorded file's contents: the request that fetched it, then the response as sent. */
export interface RecordedFile {
  recording: { endpoint: string; query: string; recordedOn: string; covers: string };
  response: unknown;
}

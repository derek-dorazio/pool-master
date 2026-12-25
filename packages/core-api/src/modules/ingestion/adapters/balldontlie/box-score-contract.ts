/**
 * The BALLDONTLIE box score responses (#2026), as far as PoolMaster reads them: each league's
 * per-game player stats endpoint, the ids that say whose line in which game a row is, and the
 * vendor fields each `SportStat` is read from.
 *
 * Built the way the other `*-contract.ts` files are: each schema names only the fields the adapter
 * uses, with the type the vendor's published OpenAPI document gives them, and lets every other
 * field through. The document requires none of them, so every field is read as optional, and a
 * stat the vendor leaves out or sends as null has no stat row. Every endpoint here needs a paid
 * plan; the free key answers 401, which the adapter reports as the plan refusing the league.
 *
 * A league's stats are the vendor's own words for its box score columns (`pts`, `bb`), so they are
 * parsed here as data (rules/domain-model-conventions-rules.md §17, *Provider keys live only in
 * ProviderMapping tables*: the provider's own words are parsed in its adapter). Which stats a
 * composite counts is the model's (#2027).
 *
 * `tests/unit/core-api/balldontlie/box-score-contract.test.ts` holds every field here against the
 * vendored copies of the documents.
 */

import { z } from 'zod';
import { SportStat } from '@poolmaster/shared/domain';
import { balldontliePaginationSchema } from './balldontlie-client';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';

/** A whole-number stat column, nullable where the vendor sends null for a stat not kept. */
const statColumn = z.number().int().nullable().optional();

/** A player as a box score row nests them: the id, and the name a finding about them shows. */
const boxScorePlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
});

/** A game as a box score row nests it: only its id is read. */
const boxScoreGameSchema = z.object({
  id: z.number().int().optional(),
});

/** The team a box score row nests: only its id is read, the team the player played for in that game (#2340). */
const boxScoreTeamSchema = z.object({
  id: z.number().int().optional(),
});

/**
 * Each column the adapter reads, by the vendor's name for it, with the stat it is. A league lists
 * each stat once (the contract test holds it).
 */
type StatColumns = Readonly<Record<string, SportStat>>;

/** American football's columns, the NFL's and college football's alike. */
const FOOTBALL_COLUMNS = {
  passing_touchdowns: SportStat.PASSING_TOUCHDOWNS,
  rushing_touchdowns: SportStat.RUSHING_TOUCHDOWNS,
  receiving_touchdowns: SportStat.RECEIVING_TOUCHDOWNS,
  receptions: SportStat.RECEPTIONS,
  passing_yards: SportStat.PASSING_YARDS,
  rushing_yards: SportStat.RUSHING_YARDS,
  receiving_yards: SportStat.RECEIVING_YARDS,
} as const satisfies StatColumns;

/** Basketball's columns, every basketball league's alike. */
const BASKETBALL_COLUMNS = {
  pts: SportStat.POINTS,
  reb: SportStat.REBOUNDS,
  ast: SportStat.ASSISTS,
} as const satisfies StatColumns;

/** The NHL's box score columns. */
const HOCKEY_COLUMNS = {
  goals: SportStat.GOALS,
  assists: SportStat.ASSISTS,
  shots_on_goal: SportStat.SHOTS_ON_GOAL,
} as const satisfies StatColumns;

/** MLB's batting columns. */
const BASEBALL_COLUMNS = {
  total_bases: SportStat.TOTAL_BASES,
  runs: SportStat.RUNS,
  rbi: SportStat.RUNS_BATTED_IN,
  bb: SportStat.WALKS,
  stolen_bases: SportStat.STOLEN_BASES,
} as const satisfies StatColumns;

/** Soccer's columns, alike for every soccer league the vendor serves. */
const SOCCER_COLUMNS = {
  goals: SportStat.GOALS,
  assists: SportStat.ASSISTS,
  shots_on_target: SportStat.SHOTS_ON_TARGET,
} as const satisfies StatColumns;

/** An object schema of every column, each a whole-number stat. */
function statShape<C extends StatColumns>(columns: C): { [K in keyof C & string]: typeof statColumn } {
  return Object.fromEntries(Object.keys(columns).map((column) => [column, statColumn])) as { [K in keyof C & string]: typeof statColumn };
}

/** A row that nests its player and its game, as most leagues' stats endpoints send them. */
function nestedRowSchema<C extends StatColumns>(columns: C) {
  return z.object({ player: boxScorePlayerSchema.optional(), game: boxScoreGameSchema.optional(), team: boxScoreTeamSchema.optional(), ...statShape(columns) });
}

const footballStatRowSchema = nestedRowSchema(FOOTBALL_COLUMNS);
const basketballStatRowSchema = nestedRowSchema(BASKETBALL_COLUMNS);
const hockeyStatRowSchema = nestedRowSchema(HOCKEY_COLUMNS);
/** MLB nests the player but names the game by `game_id`. */
const baseballStatRowSchema = z.object({ player: boxScorePlayerSchema.optional(), game_id: z.number().int().optional(), team: boxScoreTeamSchema.optional(), ...statShape(BASEBALL_COLUMNS) });
/** Soccer names the player, the match and the team by id, with no name. */
const soccerStatRowSchema = z.object({ player_id: z.number().int().optional(), match_id: z.number().int().optional(), team_id: z.number().int().optional(), ...statShape(SOCCER_COLUMNS) });

function listSchema<Row extends z.ZodType>(row: Row) {
  return z.object({ data: z.array(row), meta: balldontliePaginationSchema.optional() });
}

/** Where a box score row's ids are, whichever shape it takes. */
export interface BoxScoreRowIds {
  gameId: number | undefined;
  playerId: number | undefined;
  playerName: string | null;
  /** The team the player played for in the game, as the row names it; undefined where it names none. */
  teamId: number | undefined;
}

/** One league's per-game player stats endpoint. */
export interface BoxScoreEndpoint {
  path: string;
  /** The query parameter that takes the games' ids, as the endpoint names it. */
  gameIdsParam: string;
  schema: z.ZodType<{ data: Array<Record<string, unknown>>; meta?: { next_cursor?: number | null } }>;
  /** One row of the list, as `schema` reads it: the fields the contract test holds to the vendor's document. */
  rowSchema: z.ZodObject;
  columns: StatColumns;
  ids(row: Record<string, unknown>): BoxScoreRowIds;
}

type BoxScorePlayer = z.infer<typeof boxScorePlayerSchema>;

function playerNameOf(player: BoxScorePlayer | undefined): string | null {
  const name = [player?.first_name, player?.last_name].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
  return name.length > 0 ? name : null;
}

function nestedIds(row: Record<string, unknown>): BoxScoreRowIds {
  const { player, game, team } = row as { player?: BoxScorePlayer; game?: { id?: number }; team?: { id?: number } };
  return { gameId: game?.id, playerId: player?.id, playerName: playerNameOf(player), teamId: team?.id };
}

function nestedEndpoint(path: string, gameIdsParam: string, columns: StatColumns, row: z.ZodObject): BoxScoreEndpoint {
  return { path, gameIdsParam, schema: listSchema(row), rowSchema: row, columns, ids: nestedIds };
}

/**
 * Each league's box score endpoint, by the vendor's league code: the vendor's own paths, as the
 * readers' are. A league with none here (PGA TOUR, Formula 1) has no per-game player stats.
 */
export const BOX_SCORE_ENDPOINTS: Readonly<Record<string, BoxScoreEndpoint>> = {
  nfl: nestedEndpoint(BALLDONTLIE_PATHS.nfl.stats, 'game_ids[]', FOOTBALL_COLUMNS, footballStatRowSchema),
  ncaaf: nestedEndpoint(BALLDONTLIE_PATHS.ncaaf.stats, 'game_ids[]', FOOTBALL_COLUMNS, footballStatRowSchema),
  nba: nestedEndpoint(BALLDONTLIE_PATHS.nba.stats, 'game_ids[]', BASKETBALL_COLUMNS, basketballStatRowSchema),
  wnba: nestedEndpoint(BALLDONTLIE_PATHS.wnba.stats, 'game_ids[]', BASKETBALL_COLUMNS, basketballStatRowSchema),
  ncaab: nestedEndpoint(BALLDONTLIE_PATHS.ncaab.stats, 'game_ids[]', BASKETBALL_COLUMNS, basketballStatRowSchema),
  ncaaw: nestedEndpoint(BALLDONTLIE_PATHS.ncaaw.stats, 'game_ids[]', BASKETBALL_COLUMNS, basketballStatRowSchema),
  nhl: nestedEndpoint(BALLDONTLIE_PATHS.nhl.stats, 'game_ids', HOCKEY_COLUMNS, hockeyStatRowSchema),
  mlb: {
    path: BALLDONTLIE_PATHS.mlb.stats,
    gameIdsParam: 'game_ids[]',
    schema: listSchema(baseballStatRowSchema),
    rowSchema: baseballStatRowSchema,
    columns: BASEBALL_COLUMNS,
    ids: (row) => {
      const { player, game_id: gameId, team } = row as { player?: BoxScorePlayer; game_id?: number; team?: { id?: number } };
      return { gameId, playerId: player?.id, playerName: playerNameOf(player), teamId: team?.id };
    },
  },
  epl: soccerEndpoint(BALLDONTLIE_PATHS.epl.stats, 'match_ids'),
  mls: soccerEndpoint(BALLDONTLIE_PATHS.mls.stats, 'match_ids'),
  worldcup: soccerEndpoint(BALLDONTLIE_PATHS.worldcup.stats, 'match_ids[]'),
};

function soccerEndpoint(path: string, gameIdsParam: string): BoxScoreEndpoint {
  return {
    path,
    gameIdsParam,
    schema: listSchema(soccerStatRowSchema),
    rowSchema: soccerStatRowSchema,
    columns: SOCCER_COLUMNS,
    ids: (row) => {
      const { player_id: playerId, match_id: gameId, team_id: teamId } = row as { player_id?: number; match_id?: number; team_id?: number };
      return { gameId, playerId, playerName: null, teamId };
    },
  };
}

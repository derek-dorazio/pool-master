/**
 * The BALLDONTLIE NBA responses, as far as PoolMaster reads them (#1496).
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/nba.yml) gives them, and lets every other field through.
 * The document requires only `status_state` on a game and nothing on a team, so every other
 * field is read as optional here, and `nba-mapping.ts` refuses a row missing one it cannot do
 * without, with a `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/nba-contract.test.ts` holds every field here against the
 * vendored copy of the document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';

/** The `season_type` the regular season is read with (#2142). */
export const NBA_REGULAR_SEASON_TYPE = 'regular';

/** The `season_type` the playoffs are read with. */
export const NBA_PLAYOFFS_SEASON_TYPE = 'playoffs';

/**
 * The `season_type` the play-in tournament is read with (#2369): its own type at the vendor, whose
 * games are the PLAY_IN slot's matches, their winners and losers going where the Season's play-in
 * links say.
 */
export const NBA_PLAY_IN_SEASON_TYPE = 'playin';

/** The conferences of the league as it is now; a team in neither is no longer playing. */
export const NBA_CONFERENCES: readonly string[] = ['East', 'West'];

/**
 * `NBATeam`, from `/nba/v1/teams` and on each side of a game. The document gives `conference`
 * and `division` as enums, but they are read as any string: the teams list may also hold defunct
 * franchises with neither set, which must not fail the whole page (and with it every basketball
 * team read). `nba-mapping.ts` keeps only a team in a current conference.
 */
export const nbaTeamSchema = z.object({
  id: z.number().int().optional(),
  conference: z.string().optional(),
  division: z.string().optional(),
  full_name: z.string().optional(),
  abbreviation: z.string().optional(),
});
export type NbaTeam = z.infer<typeof nbaTeamSchema>;

export const nbaTeamListSchema = z.object({
  data: z.array(nbaTeamSchema),
});

/**
 * `NBAPlayer` from `/nba/v1/players/active` (#2777): an active player with their team and the
 * position code a roster row's position is mapped from (`position`: G, G-F, C …).
 */
const nbaPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position: z.string().optional(),
  team: nbaTeamSchema.optional(),
});

export const nbaPlayerListSchema = z.object({
  data: z.array(nbaPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `NBAGame` from `/nba/v1/games`. */
export const nbaGameSchema = z.object({
  id: z.number().int().optional(),
  /** The game's day; `datetime`, its tip-off, is null until the league sets it. */
  date: z.iso.date().optional(),
  datetime: z.iso.datetime({ offset: true }).nullable().optional(),
  season: z.number().int().optional(),
  postseason: z.boolean().optional(),
  status_state: competitionStatusStateSchema,
  home_team_score: feedGameScoreSchema,
  visitor_team_score: feedGameScoreSchema,
  home_team: nbaTeamSchema.optional(),
  visitor_team: nbaTeamSchema.optional(),
});
export type NbaGame = z.infer<typeof nbaGameSchema>;

export const nbaGameListSchema = z.object({
  data: z.array(nbaGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

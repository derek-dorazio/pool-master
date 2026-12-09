/**
 * The BALLDONTLIE NHL responses, as far as PoolMaster reads them (#1496 part 4).
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/nhl.yml) gives them, and lets every other field through.
 * The document requires only `status_state` on a game and nothing on a team, so every other
 * field is read as optional here, and `nhl-mapping.ts` refuses a row missing one it cannot do
 * without, with a `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/nhl-contract.test.ts` holds every field here against the
 * vendored copy of the document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';

/** `NHLTeam`, from `/nhl/v1/teams` and on each side of a game. */
export const nhlTeamSchema = z.object({
  id: z.number().int().optional(),
  full_name: z.string().optional(),
  tricode: z.string().optional(),
  conference_name: z.string().nullable().optional(),
  division_name: z.string().nullable().optional(),
});
export type NhlTeam = z.infer<typeof nhlTeamSchema>;

export const nhlTeamListSchema = z.object({
  data: z.array(nhlTeamSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * A team on an `NHLPlayer`'s `teams`: the team, and the one season the player played for it. The
 * document gives it no date and no current marker, and promises no order.
 */
const nhlPlayerTeamSchema = nhlTeamSchema.extend({
  season: z.number().int().nullable().optional(),
});

/** `NHLPlayer`, from `/nhl/v1/players` asked for a season (#2777): every team they played for that season. */
export const nhlPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position_code: z.string().optional(),
  teams: z.array(nhlPlayerTeamSchema).nullable().optional(),
});
export type NhlPlayer = z.infer<typeof nhlPlayerSchema>;

export const nhlPlayerListSchema = z.object({
  data: z.array(nhlPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** What a game's `start_time_utc` must be for its start to be read: an instant (#2779). */
export const nhlStartInstantSchema = z.iso.datetime({ offset: true });

/** `NHLGame` from `/nhl/v1/games`. */
export const nhlGameSchema = z.object({
  id: z.number().int().optional(),
  season: z.number().int().optional(),
  postseason: z.boolean().optional(),
  game_date: z.iso.date().optional(),
  /**
   * The game's start as an instant. The document gives it no format, so it is read as text and
   * `nhl-mapping.ts` refuses one that is no instant; null while the league has not set the time.
   */
  start_time_utc: z.string().nullable().optional(),
  home_team: nhlTeamSchema.optional(),
  away_team: nhlTeamSchema.optional(),
  home_score: feedGameScoreSchema,
  away_score: feedGameScoreSchema,
  status_state: competitionStatusStateSchema,
});
export type NhlGame = z.infer<typeof nhlGameSchema>;

export const nhlGameListSchema = z.object({
  data: z.array(nhlGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

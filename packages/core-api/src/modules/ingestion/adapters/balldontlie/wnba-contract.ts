/**
 * The BALLDONTLIE WNBA responses, as far as PoolMaster reads them (#1496).
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/wnba.yml) gives them, and lets every other field through.
 * The document requires only `status_state` on a game and nothing on a team, so every other
 * field is read as optional here, and `wnba-mapping.ts` refuses a row missing one it cannot do
 * without, with a `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/wnba-contract.test.ts` holds every field here against the
 * vendored copy of the document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';

/** `WNBATeam`, from `/wnba/v1/teams` and on each side of a game. */
export const wnbaTeamSchema = z.object({
  id: z.number().int().optional(),
  full_name: z.string().optional(),
  abbreviation: z.string().optional(),
  // The document says a string; the live teams list sends null for a side in no conference (an
  // all-star, national or placeholder side, recorded 2026-12-09, #2797), which is no franchise.
  conference: z.string().nullable().optional(),
});
export type WnbaTeam = z.infer<typeof wnbaTeamSchema>;

export const wnbaTeamListSchema = z.object({
  data: z.array(wnbaTeamSchema),
});

/**
 * `WNBAPlayer` from `/wnba/v1/players/active` (#2777): an active player with their team and the
 * position code a roster row's position is mapped from (`position_abbreviation`: G, F-C …; its
 * `position` spells the position out).
 */
const wnbaPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position_abbreviation: z.string().optional(),
  team: wnbaTeamSchema.optional(),
});

export const wnbaPlayerListSchema = z.object({
  data: z.array(wnbaPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `WNBAStanding` from `/wnba/v1/standings`: a team's playoff seed, one ranking across the league. */
export const wnbaStandingSchema = z.object({
  team: wnbaTeamSchema.optional(),
  playoff_seed: z.number().int().optional(),
});
export type WnbaStanding = z.infer<typeof wnbaStandingSchema>;

export const wnbaStandingListSchema = z.object({
  data: z.array(wnbaStandingSchema),
});

/** `WNBAGame` from `/wnba/v1/games`. */
export const wnbaGameSchema = z.object({
  id: z.number().int().optional(),
  date: z.iso.datetime({ offset: true }).optional(),
  season: z.number().int().optional(),
  postseason: z.boolean().optional(),
  status_state: competitionStatusStateSchema,
  home_team: wnbaTeamSchema.optional(),
  visitor_team: wnbaTeamSchema.optional(),
  home_score: feedGameScoreSchema,
  away_score: feedGameScoreSchema,
});
export type WnbaGame = z.infer<typeof wnbaGameSchema>;

export const wnbaGameListSchema = z.object({
  data: z.array(wnbaGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

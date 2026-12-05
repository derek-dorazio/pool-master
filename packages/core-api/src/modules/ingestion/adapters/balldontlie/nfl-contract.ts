/**
 * The BALLDONTLIE NFL responses, as far as PoolMaster reads them (#1496).
 *
 * Built the way `pga-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/nfl.yml) gives them, and lets every other field through.
 * The document requires only `status_state` and `updated_at` on a game and nothing on a team,
 * so every other field is read as optional here, and `nfl-mapping.ts` refuses a row missing one
 * it cannot do without, with a `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/nfl-contract.test.ts` holds every field here against the
 * vendored copy of the document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';
import { ProviderSeasonType } from '@poolmaster/shared/domain';
import type { GamesEndpoint } from './provider-slot-places';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';

/** The `season_types[]` values of `/nfl/v1/games`: 1 is the preseason, which no event covers. */
const NflSeasonType = {
  REGULAR_SEASON: 2,
  POSTSEASON: 3,
} as const;

/** `NFLTeam`, from `/nfl/v1/teams` and on each side of a game. */
export const nflTeamSchema = z.object({
  id: z.number().int().optional(),
  conference: z.enum(['AFC', 'NFC']).optional(),
  division: z.enum(['NORTH', 'SOUTH', 'EAST', 'WEST']).optional(),
  location: z.string().optional(),
  name: z.string().optional(),
  full_name: z.string().optional(),
  abbreviation: z.string().optional(),
});
export type NflTeam = z.infer<typeof nflTeamSchema>;

export const nflTeamListSchema = z.object({
  data: z.array(nflTeamSchema),
});

/**
 * `NFLPlayer` from `/nfl/v1/players/active` (#2025): an active player with their team and the
 * position code a roster row's position is mapped from (`position_abbreviation`).
 */
const nflPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position_abbreviation: z.string().optional(),
  team: nflTeamSchema.optional(),
});
export type NflPlayer = z.infer<typeof nflPlayerSchema>;

export const nflPlayerListSchema = z.object({
  data: z.array(nflPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `NFLGame` from `/nfl/v1/games`. */
export const nflGameSchema = z.object({
  id: z.number().int().optional(),
  home_team: nflTeamSchema.optional(),
  visitor_team: nflTeamSchema.optional(),
  week: z.number().int().optional(),
  date: z.iso.datetime({ offset: true }).optional(),
  season: z.number().int().optional(),
  postseason: z.boolean().optional(),
  status_state: competitionStatusStateSchema,
  home_team_score: feedGameScoreSchema,
  visitor_team_score: feedGameScoreSchema,
  // Each quarter's and the overtime's points (#2476). The document names no period in play, so a
  // quarter is read only once the game is final; read as nullable, as the fantasy game document has them.
  home_team_q1: z.number().int().nullable().optional(),
  home_team_q2: z.number().int().nullable().optional(),
  home_team_q3: z.number().int().nullable().optional(),
  home_team_q4: z.number().int().nullable().optional(),
  home_team_ot: z.number().int().nullable().optional(),
  visitor_team_q1: z.number().int().nullable().optional(),
  visitor_team_q2: z.number().int().nullable().optional(),
  visitor_team_q3: z.number().int().nullable().optional(),
  visitor_team_q4: z.number().int().nullable().optional(),
  visitor_team_ot: z.number().int().nullable().optional(),
});
export type NflGame = z.infer<typeof nflGameSchema>;

const nflGameListSchema = z.object({
  data: z.array(nflGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * The NFL's row of the games endpoint table (#2182): a season's games of the season types the
 * league's slot mappings name, asked for by `season_types[]` (#2442), each game's place its
 * `postseason` flag's season type and the vendor's `week`, which numbers the postseason's rounds too.
 */
export const NFL_GAMES_ENDPOINT: GamesEndpoint<NflGame> = {
  path: BALLDONTLIE_PATHS.nfl.games,
  schema: nflGameListSchema,
  season: { param: 'seasons[]', list: true },
  query: {},
  seasonTypeRequest: {
    param: 'season_types[]',
    list: true,
    spellings: [{ seasonType: ProviderSeasonType.REGULAR_SEASON, value: NflSeasonType.REGULAR_SEASON }, { seasonType: ProviderSeasonType.POSTSEASON, value: NflSeasonType.POSTSEASON }],
  },
  seasonType: {
    field: 'postseason',
    spellings: [{ value: false, seasonType: ProviderSeasonType.REGULAR_SEASON }, { value: true, seasonType: ProviderSeasonType.POSTSEASON }],
  },
  place: 'week',
};

/**
 * `NFLStandings` from `/nfl/v1/standings`: a team's place in its conference. `playoff_seed` is the
 * team's seed in its conference; the postseason's field is the seeds 1 to 7 of each (#1728).
 */
export const nflStandingSchema = z.object({
  team: nflTeamSchema.optional(),
  playoff_seed: z.number().int().optional(),
});
export type NflStanding = z.infer<typeof nflStandingSchema>;

export const nflStandingListSchema = z.object({
  data: z.array(nflStandingSchema),
});

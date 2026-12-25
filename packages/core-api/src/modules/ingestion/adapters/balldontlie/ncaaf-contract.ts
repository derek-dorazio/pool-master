/**
 * The BALLDONTLIE college football responses, as far as PoolMaster reads them (#1496): games and
 * teams (`/ncaaf/v1`), for the College Football Playoff.
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/ncaaf.yml) gives them, and lets every other field through.
 * The document requires only `status_state` on a game and nothing on a team, so every other
 * field is read as optional here, and `ncaaf-mapping.ts` refuses a row missing one it cannot do
 * without, with a `BalldontlieContractError` naming it.
 *
 * The document gives a game no postseason flag, bowl name or venue, only a week numbered on across
 * the whole season (#2165), which is why the playoff's games are placed by the Season slots' date
 * windows (#2012) and a bowl or title game by a root admin's confirmation, not by its week.
 *
 * `tests/unit/core-api/balldontlie/ncaaf-contract.test.ts` holds every field here against the
 * vendored copy of the document.
 */

import { z } from 'zod';
import { ProviderSeasonType } from '@poolmaster/shared/domain';
import type { GamesEndpoint } from './provider-slot-places';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';

/** `NCAAFTeam`, from `/ncaaf/v1/teams` and on each side of a game. */
export const ncaafTeamSchema = z.object({
  id: z.number().int().optional(),
  // The document says a string; the live teams list sends the conference's numeric id, and null
  // for a team in none (recorded 2026-12-09, #2797). Each is read; a code is kept exactly as sent.
  conference: z.union([z.string(), z.number().int()]).nullable().optional(),
  full_name: z.string().optional(),
  abbreviation: z.string().optional(),
});
export type NcaafTeam = z.infer<typeof ncaafTeamSchema>;

export const ncaafTeamListSchema = z.object({
  data: z.array(ncaafTeamSchema),
});

/**
 * `NCAAFPlayer` from `/ncaaf/v1/players/active` (#2930): an active player with their team and the
 * position code a roster row's position is mapped from (`position_abbreviation`: QB, RB, WR …;
 * `position` is the position's full name). The document says the code may be null; such a player
 * has no position to be picked at.
 */
const ncaafPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position_abbreviation: z.string().nullable().optional(),
  team: ncaafTeamSchema.optional(),
});

export const ncaafPlayerListSchema = z.object({
  data: z.array(ncaafPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `NCAAFGame` from `/ncaaf/v1/games`. */
export const ncaafGameSchema = z.object({
  id: z.number().int().optional(),
  date: z.iso.datetime({ offset: true }).optional(),
  season: z.number().int().optional(),
  /** The week, numbered on across the whole season into the bowls and the playoff: no season type says which (#2165). */
  week: z.number().int().optional(),
  status_state: competitionStatusStateSchema,
  home_team: ncaafTeamSchema.optional(),
  visitor_team: ncaafTeamSchema.optional(),
  home_score: feedGameScoreSchema,
  away_score: feedGameScoreSchema,
  /** The period in play, counted on from the fourth quarter into overtime (#2476). */
  period: z.number().int().nullable().optional(),
  // Each quarter's points, and every overtime's as one total (#2476).
  home_score_q1: z.number().int().nullable().optional(),
  home_score_q2: z.number().int().nullable().optional(),
  home_score_q3: z.number().int().nullable().optional(),
  home_score_q4: z.number().int().nullable().optional(),
  home_score_ot: z.number().int().nullable().optional(),
  away_score_q1: z.number().int().nullable().optional(),
  away_score_q2: z.number().int().nullable().optional(),
  away_score_q3: z.number().int().nullable().optional(),
  away_score_q4: z.number().int().nullable().optional(),
  away_score_ot: z.number().int().nullable().optional(),
});
export type NcaafGame = z.infer<typeof ncaafGameSchema>;

export const ncaafGameListSchema = z.object({
  data: z.array(ncaafGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * College football's row of the games endpoint table (#2182, #2165): a season's games, asked for by
 * `seasons[]` with no season-type filter, each game's place the vendor's `week`. The week is
 * numbered on across the whole season into the bowls and the playoff and no field names a season
 * type, so every place is WHOLE_SEASON; which weeks are synced is the slot mappings' to say.
 */
export const NCAAF_GAMES_ENDPOINT: GamesEndpoint<NcaafGame> = {
  path: BALLDONTLIE_PATHS.ncaaf.games,
  schema: ncaafGameListSchema,
  season: { param: 'seasons[]', list: true },
  query: {},
  placeSeasonType: ProviderSeasonType.WHOLE_SEASON,
  place: 'week',
};

/**
 * `NCAAFRanking` from `/ncaaf/v1/rankings` (#2165): one team's rank in a season's week's poll. The
 * document names no field required; the team's id, the week and the rank are, since a rank names
 * no team or week without them. Unproven: the free key answers 401, and no response is recorded.
 * The document does not say which poll it is, or what a week with none answers.
 */
const ncaafRankingSchema = z.object({
  team: ncaafTeamSchema.extend({ id: z.number().int() }),
  week: z.number().int(),
  rank: z.number().int().min(1),
});

export const ncaafRankingListSchema = z.object({
  data: z.array(ncaafRankingSchema),
});

/**
 * The BALLDONTLIE soccer responses of a league read by matchweek, as far as PoolMaster reads them
 * (#1496, #3857): a season's matches, each numbered by its round, and the season's teams. The
 * vendor serves every such league in one shape under its own paths, so one schema reads them all.
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI documents give them, and lets every
 * other field through. The vendor's soccer documents describe a match (`SoccerMatch`) and a team
 * (`SoccerTeam`) by the same components. A document requires only `status_state` on a match and
 * nothing on a team, so every other field is read as optional here, and
 * `soccer-matchweek-mapping.ts` refuses a row missing one it cannot do without, with a
 * `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/soccer-matchweek-contract.test.ts` holds every field here
 * against the vendored copy of each league's document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema } from './competition-status';
import type { GamesEndpoint } from './provider-slot-places';

/** `SoccerTeam`, from a season's teams list. A match names its teams by id alone. */
export const soccerTeamSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().optional(),
  abbreviation: z.string().nullable().optional(),
});
export type SoccerTeam = z.infer<typeof soccerTeamSchema>;

export const soccerTeamListSchema = z.object({
  data: z.array(soccerTeamSchema),
});

/** `SoccerMatch`, from a season's matches. */
export const soccerMatchSchema = z.object({
  id: z.number().int().optional(),
  home_team_id: z.number().int().nullable().optional(),
  away_team_id: z.number().int().nullable().optional(),
  date: z.iso.datetime({ offset: true }).optional(),
  status_state: competitionStatusStateSchema,
  home_score: z.number().int().nullable().optional(),
  away_score: z.number().int().nullable().optional(),
  round_number: z.number().int().nullable().optional(),
});
export type SoccerMatch = z.infer<typeof soccerMatchSchema>;

export const soccerMatchListSchema = z.object({
  data: z.array(soccerMatchSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** A matchweek league's row of the endpoint table, as far as the shared reader asks it. */
export interface SoccerMatchweekPaths {
  readonly games: string;
  readonly teams: string;
}

/**
 * A matchweek league's games endpoint (#2182, #3857): a season's matches at the row's path, each
 * match's place its `round_number` in the regular season. The endpoint takes no round filter, so a
 * season is read whole. Which league it is, is only the row it is handed.
 */
export function soccerMatchweekEndpoint(paths: SoccerMatchweekPaths): GamesEndpoint<SoccerMatch> {
  return {
    path: paths.games,
    schema: soccerMatchListSchema,
    season: { param: 'season', list: false },
    query: {},
    place: 'round_number',
  };
}

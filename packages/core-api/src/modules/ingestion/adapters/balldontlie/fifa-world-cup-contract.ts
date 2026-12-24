/**
 * The BALLDONTLIE FIFA World Cup responses, as far as PoolMaster reads them (#1496, #1728, 10h.3a):
 * an edition's matches, teams and group standings (`/fifa/worldcup/v1`), and its row of the games
 * endpoint table.
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI document
 * (https://www.balldontlie.io/openapi/fifa.yml) gives them, and lets every other field through.
 * The document requires only `status_state` on a match and nothing on a team, so every other
 * field is read as optional here, and `fifa-world-cup-mapping.ts` refuses a row missing one it
 * cannot do without, with a `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/fifa-world-cup-contract.test.ts` holds every field here
 * against the vendored copy of the document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema } from './balldontlie-client';
import { competitionStatusStateSchema } from './competition-status';
import { ProviderSeasonType } from '@poolmaster/shared/domain';
import type { GamesEndpoint } from './provider-slot-places';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';

/** `FIFATeam`: a nation, from an edition's teams and on each side of a match. */
export const fifaTeamSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().optional(),
  abbreviation: z.string().nullable().optional(),
});
export type FifaTeam = z.infer<typeof fifaTeamSchema>;

export const fifaTeamListSchema = z.object({
  data: z.array(fifaTeamSchema),
});

/**
 * `FIFARoster`, one squad entry of an edition (#3878): the player, the nation they play for, and
 * the position code a roster row's position is mapped from, the entry's `position`.
 */
export const fifaRosterSchema = z.object({
  team_id: z.number().int().optional(),
  position: z.string().nullable().optional(),
  player: z.object({
    id: z.number().int().optional(),
    name: z.string().optional(),
  }).optional(),
});
export type FifaRoster = z.infer<typeof fifaRosterSchema>;

export const fifaRosterListSchema = z.object({
  data: z.array(fifaRosterSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `FIFASeason`: the edition a match belongs to, by its year. */
export const fifaSeasonSchema = z.object({
  year: z.number().int().optional(),
});

/** `FIFAStage`: a match's stage, by name ("Round of 16") and its place in the edition's order. */
export const fifaStageSchema = z.object({
  name: z.string().optional(),
  order: z.number().int().optional(),
});

/**
 * `FIFAMatchTeamSource`: where a knockout side not yet decided comes from: the winner (or loser)
 * of an earlier match by its number, or a group's place.
 */
export const fifaMatchTeamSourceSchema = z.object({
  type: z.string().optional(),
  source_match_number: z.number().int().nullable().optional(),
  /** The group a group-place source names ("A"). Not read: the bracket is the Season's seats (10h.3a). */
  source_group_name: z.string().nullable().optional(),
});

/**
 * `FIFAGroup`: a group stage match's group, and a standing's. A match with one is a group stage
 * match; its `name` ("A") is the value a seed group's provider mapping row names (10h.3a).
 */
export const fifaGroupSchema = z.object({
  name: z.string().optional(),
});

/** `FIFAMatch`, from an edition's matches. A knockout side is null until it is decided. */
export const fifaMatchSchema = z.object({
  id: z.number().int().optional(),
  match_number: z.number().int().nullable().optional(),
  datetime: z.iso.datetime({ offset: true }).optional(),
  status_state: competitionStatusStateSchema,
  season: fifaSeasonSchema.optional(),
  stage: fifaStageSchema.optional(),
  group: fifaGroupSchema.nullable().optional(),
  home_team: fifaTeamSchema.nullable().optional(),
  away_team: fifaTeamSchema.nullable().optional(),
  home_team_source: fifaMatchTeamSourceSchema.nullable().optional(),
  away_team_source: fifaMatchTeamSourceSchema.nullable().optional(),
  home_score: z.number().int().nullable().optional(),
  away_score: z.number().int().nullable().optional(),
  home_score_penalties: z.number().int().nullable().optional(),
  away_score_penalties: z.number().int().nullable().optional(),
});
export type FifaMatch = z.infer<typeof fifaMatchSchema>;

export const fifaMatchListSchema = z.object({
  data: z.array(fifaMatchSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * The World Cup's row of the games endpoint table (#2182, 10h.3a): an edition's matches, each
 * knockout match's code its stage's place in the vendor's order of the edition's stages (`POST:n`),
 * which the knockout slots' provider mappings name. A group stage match has a group and no
 * postseason spelling, so it has no code and places on no slot until its matchday is fed. The
 * slots' codes are the 48-team edition's stage orders (round of 32 = 2 to final = 7): a past
 * edition of another shape (2022's, final = 6) is history entered once and never synced, since
 * its orders would place games on the wrong slots. Should one ever need syncing, that is a Model
 * gap (per-Season slot places), not a branch here.
 */
export const WORLD_CUP_MATCHES_ENDPOINT: GamesEndpoint<FifaMatch> = {
  path: BALLDONTLIE_PATHS.worldcup.games,
  schema: fifaMatchListSchema,
  season: { param: 'seasons[]', list: true },
  query: {},
  seasonType: { field: 'group', spellings: [{ value: null, seasonType: ProviderSeasonType.POSTSEASON }, { value: undefined, seasonType: ProviderSeasonType.POSTSEASON }] },
  place: 'stage',
  placeField: 'order',
  // A group match names no place (its group is no season type's spelling): it is kept by its kickoff
  // in the Season's group matchday windows (#2241).
  start: 'datetime',
};

/** `FIFAStanding`, from an edition's group standings: a team's place in its group (10h.3a). */
export const fifaStandingSchema = z.object({
  team: fifaTeamSchema.optional(),
  group: fifaGroupSchema.optional(),
  position: z.number().int().optional(),
});
export type FifaStanding = z.infer<typeof fifaStandingSchema>;

export const fifaStandingListSchema = z.object({
  data: z.array(fifaStandingSchema),
});

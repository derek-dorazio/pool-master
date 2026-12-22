/**
 * The BALLDONTLIE NCAA basketball tournament responses, men's (`/ncaab`) and women's (`/ncaaw`),
 * as far as PoolMaster reads them (#1496).
 *
 * Built the way `nfl-contract.ts` is: each schema names only the fields the adapter uses, with
 * the type and nullability the vendor's published OpenAPI documents
 * (https://www.balldontlie.io/openapi/ncaab.yml and ncaaw.yml) give them, and lets every other
 * field through. The two documents describe a bracket game and a team the same way in every
 * field read here, so one schema serves both. They require only `status_state` on a bracket game
 * and nothing on a team, so every other field is read as optional here, and
 * `ncaa-tournament-mapping.ts` refuses a row missing one it cannot do without, with a
 * `BalldontlieContractError` naming it.
 *
 * `tests/unit/core-api/balldontlie/ncaa-tournament-contract.test.ts` holds every field here
 * against the vendored copy of each document.
 */

import { z } from 'zod';
import { balldontliePaginationSchema, type BalldontliePage } from './balldontlie-client';
import { competitionStatusStateSchema, feedGameScoreSchema } from './competition-status';
import { BALLDONTLIE_PATHS } from './balldontlie-endpoints';
import type { FeedPeriod } from './period-scores';

/** `NCAABTeam` / `NCAAWTeam`, from the teams list. */
export const ncaaTeamSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().optional(),
  full_name: z.string().optional(),
  abbreviation: z.string().nullable().optional(),
  conference_id: z.number().int().nullable().optional(),
});
export type NcaaTeam = z.infer<typeof ncaaTeamSchema>;

export const ncaaTeamListSchema = z.object({
  data: z.array(ncaaTeamSchema),
});

/**
 * `NCAABPlayer` / `NCAAWPlayer` from the league's active players list (#2930): an active player
 * with their team and the position code a roster row's position is mapped from (`position`: G, F,
 * C). Both documents say the position may be null; such a player has no position to be picked at.
 */
const ncaaPlayerSchema = z.object({
  id: z.number().int().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  position: z.string().nullable().optional(),
  team: ncaaTeamSchema.optional(),
});

export const ncaaPlayerListSchema = z.object({
  data: z.array(ncaaPlayerSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** `NCAABBracketTeam` / `NCAAWBracketTeam`: one side of a bracket game, null id while the side is still to be decided. */
export const ncaaBracketTeamSchema = z.object({
  id: z.number().int().nullable().optional(),
  name: z.string().optional(),
  full_name: z.string().nullable().optional(),
  seed: z.string().nullable().optional(),
  score: z.number().int().nullable().optional(),
});
export type NcaaBracketTeam = z.infer<typeof ncaaBracketTeamSchema>;

/** `NCAABBracket` / `NCAAWBracket`, from the bracket: one tournament game, with or without its teams yet. */
export const ncaaBracketGameSchema = z.object({
  game_id: z.number().int().nullable().optional(),
  season: z.number().int().optional(),
  round: z.number().int().optional(),
  date: z.iso.datetime({ offset: true }).nullable().optional(),
  status_state: competitionStatusStateSchema,
  home_team: ncaaBracketTeamSchema.nullable().optional(),
  away_team: ncaaBracketTeamSchema.nullable().optional(),
});

export const ncaaBracketListSchema = z.object({
  data: z.array(ncaaBracketGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * `NCAABBracket`: the men's bracket also names each game's region (#1728), which the women's
 * document (`NCAAWBracket`) does not, so the men's bracket is read with this schema.
 */
export const ncaabBracketGameSchema = ncaaBracketGameSchema.extend({
  region_id: z.number().int().nullable().optional(),
  region_label: z.string().nullable().optional(),
});
/** A bracket game of either league; a women's game never has a region. */
export type NcaaBracketGame = z.infer<typeof ncaabBracketGameSchema>;

export const ncaabBracketListSchema = z.object({
  data: z.array(ncaabBracketGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

/** A period's points as both documents send them: null while the period has none. */
const periodPoints = z.number().int().nullable().optional();
/** Each overtime's points, "for each overtime period" in the documents' words: in the order played. */
const overtimePoints = z.array(z.number().int()).nullable().optional();

/**
 * The fields of `NCAABGame` and `NCAAWGame` the adapter reads that the two documents describe the
 * same way. The men's also has `postseason`, which nothing reads. A game names no tournament, round
 * or seed: its competition's seats place it by its two teams (#2155).
 */
const ncaaGameFields = {
  id: z.number().int().optional(),
  date: z.iso.datetime({ offset: true }).optional(),
  season: z.number().int().optional(),
  status_state: competitionStatusStateSchema,
  /** The period in play, counted on from the last period of play into overtime. */
  period: z.number().int().nullable().optional(),
  home_team: ncaaTeamSchema.optional(),
  visitor_team: ncaaTeamSchema.optional(),
  home_score: feedGameScoreSchema,
  away_score: feedGameScoreSchema,
};

/** Each overtime's points from the two teams' lists, paired in the order played (#2476). */
function overtimesOf(home: readonly number[] | null | undefined, away: readonly number[] | null | undefined): FeedPeriod[] {
  const count = Math.max(home?.length ?? 0, away?.length ?? 0);
  return Array.from({ length: count }, (_unused, index) => ({ home: home?.[index], away: away?.[index] }));
}

/**
 * A games list row of either league, with its periods as the feed sends them (#2476): each
 * league's document names its periods in its own fields (the men's halves, the women's quarters),
 * read into one shape here.
 */
export type NcaaGame = z.output<typeof ncaabGameSchema>;

/** `NCAABGame`, from the men's games list: two halves, and each overtime's points. */
const ncaabGameSchema = z.object({
  ...ncaaGameFields,
  home_score_h1: periodPoints,
  away_score_h1: periodPoints,
  home_score_h2: periodPoints,
  away_score_h2: periodPoints,
  home_ot_scores: overtimePoints,
  away_ot_scores: overtimePoints,
}).transform(({ home_score_h1, away_score_h1, home_score_h2, away_score_h2, home_ot_scores, away_ot_scores, ...game }) => ({
  ...game,
  periods: {
    regular: [{ home: home_score_h1, away: away_score_h1 }, { home: home_score_h2, away: away_score_h2 }],
    overtime: overtimesOf(home_ot_scores, away_ot_scores),
  },
}));

/**
 * `NCAAWGame`, from the women's games list: four quarters, and each overtime's points where the
 * feed lists them one by one, or else their one total.
 */
const ncaawGameSchema = z.object({
  ...ncaaGameFields,
  home_score_q1: periodPoints,
  away_score_q1: periodPoints,
  home_score_q2: periodPoints,
  away_score_q2: periodPoints,
  home_score_q3: periodPoints,
  away_score_q3: periodPoints,
  home_score_q4: periodPoints,
  away_score_q4: periodPoints,
  home_score_ot: periodPoints,
  away_score_ot: periodPoints,
  home_ot_scores: overtimePoints,
  away_ot_scores: overtimePoints,
}).transform(({
  home_score_q1, away_score_q1, home_score_q2, away_score_q2, home_score_q3, away_score_q3, home_score_q4, away_score_q4,
  home_score_ot, away_score_ot, home_ot_scores, away_ot_scores, ...game
}): NcaaGame => {
  const each = overtimesOf(home_ot_scores, away_ot_scores);
  return {
    ...game,
    periods: {
      regular: [
        { home: home_score_q1, away: away_score_q1 },
        { home: home_score_q2, away: away_score_q2 },
        { home: home_score_q3, away: away_score_q3 },
        { home: home_score_q4, away: away_score_q4 },
      ],
      overtime: each.length > 0 ? each : [{ home: home_score_ot, away: away_score_ot }],
    },
  };
});

const ncaabGameListSchema = z.object({
  data: z.array(ncaabGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

const ncaawGameListSchema = z.object({
  data: z.array(ncaawGameSchema),
  meta: balldontliePaginationSchema.optional(),
});

/**
 * Each NCAA tournament league as the vendor serves it: its row of the endpoint table and whether its
 * bracket document names regions, the vendor's knowledge, kept with its contract (#2442).
 */
export interface NcaaTournamentLeague {
  /** Its row of the vendor's endpoint table (#2442). */
  paths: { bracket: string; teams: string; games: string; activePlayers: string };
  /** One game of its games list, its periods read from its own document's fields (#2476). */
  gameSchema: z.ZodType<NcaaGame>;
  /** Its games list, of `gameSchema`'s games. */
  gameListSchema: z.ZodType<BalldontliePage<NcaaGame>>;
  /**
   * Whether its bracket names each game's region (`region_id`, `region_label`). The men's does;
   * the women's document has no region, so its bracket's shape cannot be read (#1728).
   */
  bracketRegions: boolean;
}

export const NCAA_MEN: NcaaTournamentLeague = {
  paths: BALLDONTLIE_PATHS.ncaab,
  gameSchema: ncaabGameSchema,
  gameListSchema: ncaabGameListSchema,
  bracketRegions: true,
};

export const NCAA_WOMEN: NcaaTournamentLeague = {
  paths: BALLDONTLIE_PATHS.ncaaw,
  gameSchema: ncaawGameSchema,
  gameListSchema: ncaawGameListSchema,
  bracketRegions: false,
};

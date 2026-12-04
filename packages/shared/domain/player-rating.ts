/**
 * A player's rating (#2028, plans/league-model-redesign.md §5): what player tiers and prices order
 * players by. The one place it is computed; every reader takes the value stored on the roster row.
 */

/** A league's rating settings (`PlatformRatingProfile`): every number the rating uses. */
export interface RatingProfileNumbers {
  /** How many of the team's latest completed Games the rating looks at. */
  gamesCounted: number;
  /** How many of the lowest values in that window are dropped before averaging. */
  lowestDropped: number;
  /**
   * The baseline blend: a Game missing from a short history (the team has played fewer than
   * `gamesCounted`) counts as this percent of the position's baseline rating.
   */
  baselineFillPercent: number;
}

/**
 * The rating of one player, from their scores in their team's latest completed Games, newest
 * first, at most `gamesCounted` of them: a Game they did not play is a 0 in `scores`. A history
 * shorter than the window is filled with the position's baseline (`baselineFillPercent` of it);
 * the lowest `lowestDropped` values are dropped and the rest averaged, to two decimal places. No
 * position multiplier.
 */
export function playerRating(input: {
  scores: readonly number[];
  baselineRating: number;
  profile: RatingProfileNumbers;
}): number {
  const { gamesCounted, lowestDropped, baselineFillPercent } = input.profile;
  const played = input.scores.slice(0, gamesCounted);
  const fill = input.baselineRating * baselineFillPercent / 100;
  const window = [...played, ...Array.from({ length: gamesCounted - played.length }, () => fill)];
  const kept = [...window].sort((left, right) => left - right).slice(Math.min(lowestDropped, window.length - 1));
  return roundRating(kept.reduce((total, value) => total + value, 0) / kept.length);
}

/** The places a rating is kept to: what the database gives back exactly, so an unchanged rating reads back equal and is not written again. */
const RATING_DECIMAL_PLACES = 2;

function roundRating(value: number): number {
  const scale = 10 ** RATING_DECIMAL_PLACES;
  return Math.round(value * scale) / scale;
}

/**
 * The ranges each rating profile number is held to, in the API and the database alike. A window
 * of more Games than a season's regular weeks would reach back past the last one.
 */
export const RATING_PROFILE_GAMES_COUNTED_RANGE = { min: 1, max: 20 } as const;
export const RATING_PROFILE_LOWEST_DROPPED_RANGE = { min: 0, max: RATING_PROFILE_GAMES_COUNTED_RANGE.max - 1 } as const;
export const RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE = { min: 0, max: 100 } as const;

/** A rating profile (`PlatformRatingProfile`): code and description, plus its numbers. */
export interface PlatformRatingProfile extends RatingProfileNumbers {
  id: string;
  /** Its key: STANDARD. Migrations and test data find a profile by it. */
  code: string;
  /** Plain English for agents and root admins. */
  description: string;
}

/**
 * The Seasons a rating window reaches (#2028, #2030): the current Season and the one before it,
 * from the league's Seasons newest first (by championship year); none when the current Season is
 * not among them. A window reaches across one Season boundary and no further.
 */
export function ratingWindowSeasonIds(seasonsNewestFirst: ReadonlyArray<{ id: string }>, currentSeasonId: string): string[] {
  const current = seasonsNewestFirst.findIndex((season) => season.id === currentSeasonId);
  return current === -1 ? [] : seasonsNewestFirst.slice(current, current + 2).map((season) => season.id);
}

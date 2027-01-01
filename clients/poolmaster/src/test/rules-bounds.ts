import type { ContestRulesLimitsDto, ContestScoringBoundsDto, TieredRosterChoiceDto } from '@/lib/api';

/** The rules limits the API sends on a template or a managed contest (#2107), for fixtures. */
export const RULES_LIMITS: ContestRulesLimitsDto = { rosterSizeMin: 2, rosterSizeMax: 12, picksPerEntryMax: 12, maxSquaresPerEntryMax: 100, livesMax: 2, rankedTopNMax: null };

/** The scoring bounds the API sends on a template or a managed contest (#2018), for fixtures. */
export const SCORING_BOUNDS: ContestScoringBoundsDto = {
  placePoints: { min: 0, max: 1000 },
  didNotFinishPoints: { min: 0, max: 1000 },
  pointsPerWin: { min: 1, max: 1000 },
  roundMultiplier: { min: 1, max: 4 },
  upsetBonusPerSeed: { min: 0, max: 100 },
};

/**
 * The API's answer, row by row, for an event of this many tiers whose smallest tier holds 8:
 * [picksPerTier, rosterSize, countedScoresDefault]. Copied from the API's answers, never worked out.
 */
const CHOICES_BY_TIER_COUNT: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
  [],
  [[1, 1, 1], [2, 2, 1], [3, 3, 1], [4, 4, 1], [5, 5, 1], [6, 6, 1], [7, 7, 1], [8, 8, 1]],
  [[1, 2, 1], [2, 4, 1], [3, 6, 1], [4, 8, 1], [5, 10, 1], [6, 12, 1], [7, 14, 1], [8, 16, 1]],
  [[1, 3, 1], [2, 6, 2], [3, 9, 3], [4, 12, 4], [5, 15, 5], [6, 18, 6], [7, 21, 7], [8, 24, 8]],
  [[1, 4, 2], [2, 8, 4], [3, 12, 6], [4, 16, 8], [5, 20, 10], [6, 24, 12], [7, 28, 14], [8, 32, 16]],
  [[1, 5, 3], [2, 10, 6], [3, 15, 9], [4, 20, 12], [5, 25, 15], [6, 30, 18], [7, 35, 21], [8, 40, 24]],
  [[1, 6, 4], [2, 12, 8], [3, 18, 12], [4, 24, 16], [5, 30, 20], [6, 36, 24], [7, 42, 28], [8, 48, 32]],
  [[1, 7, 5], [2, 14, 10], [3, 21, 15], [4, 28, 20], [5, 35, 25], [6, 42, 30], [7, 49, 35], [8, 56, 40]],
  [[1, 8, 6], [2, 16, 12], [3, 24, 18], [4, 32, 24], [5, 40, 30], [6, 48, 36], [7, 56, 42], [8, 64, 48]],
];

/**
 * The picks-per-tier choices the API sends for an event of `tierCount` tiers (#2107), up to
 * `picksPerTierMax` (the smallest tier's size, at most 8), for fixtures.
 */
export function tieredChoices(tierCount: number, picksPerTierMax = 8): TieredRosterChoiceDto[] {
  const rows = CHOICES_BY_TIER_COUNT.at(tierCount);
  if (rows === undefined || picksPerTierMax > 8) {
    throw new Error(`No fixture answer for ${String(tierCount)} tiers of at least ${String(picksPerTierMax)}: add the API's rows.`);
  }
  return rows.slice(0, picksPerTierMax).map(([picksPerTier, rosterSize, countedScoresDefault]) => ({ picksPerTier, rosterSize, countedScoresDefault }));
}

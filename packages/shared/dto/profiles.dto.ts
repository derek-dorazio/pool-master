/**
 * Tier and pricing profile DTOs (#1844): platform-level definitions each sport league names one of
 * (`SportLeagueDto.platformTierProfileId`, `platformPricingProfileId`). Nothing is set per sport. Root admin only.
 * Also the scoring (#2027), rating (#2028) and points and championship (#2483) profiles, which a
 * migration seeds and nothing edits.
 */
import { z } from 'zod';
import {
  BudgetPricingProfileSchema,
  ChampionshipCounting,
  PointsProfileKind,
  EqualGroupsLayoutSchema,
  ProfileSourcesSchema,
  RangesLayoutSchema,
  RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE,
  RATING_PROFILE_GAMES_COUNTED_RANGE,
  RATING_PROFILE_LOWEST_DROPPED_RANGE,
  SportStat,
  TierRangeSchema,
  CODE_MAX_LENGTH,
} from '@poolmaster/shared/domain';
import { PointsProfilePlaceDtoSchema } from './championship.dto';
import { DateTimeSchema } from './common.dto';
import { registerSchema } from './schema-registry';

const ProfileNameSchema = z.string().trim().min(1).max(50).describe('The root admin\'s name for the profile, unique among its kind: "6 tiers of 10", "Standard". Screens read the display strings keyed by the code, and show this only for a profile whose strings are not seeded yet.');
const ProfileCodeSchema = z.string().trim().min(1).max(CODE_MAX_LENGTH).regex(/^[A-Z][A-Z0-9_]*$/, 'Use capital letters, digits and underscores, starting with a letter.')
  .describe('The profile\'s key, unique among its kind: TIERS_6_OF_10, STANDARD. Capital letters, digits and underscores, starting with a letter. Migrations, seed scripts and test data find a profile by it, never by its name.');
const ProfileDescriptionSchema = z.string().trim().min(1, 'Say what the profile is for.').max(500)
  .describe('Plain English for agents and root admins: what the profile is and why it exists. Not shown to commissioners or members, who read the display strings keyed by the code (tierProfile.<CODE>.name, pricingProfile.<CODE>.name).');
const SportLeagueCountSchema = z.number().int().describe('How many sport leagues name the profile. One any league names can\'t be deleted.');

// --- Tier profiles ----------------------------------------------------------

const TierProfileIdentity = { code: ProfileCodeSchema, name: ProfileNameSchema, description: ProfileDescriptionSchema, sources: ProfileSourcesSchema };
const SavedProfile = { id: z.uuid(), sportLeagueCount: SportLeagueCountSchema, createdAt: DateTimeSchema, updatedAt: DateTimeSchema };

const PlatformTierProfileWriteRequestSchema = z.discriminatedUnion('type', [
  EqualGroupsLayoutSchema.extend(TierProfileIdentity),
  RangesLayoutSchema.extend(TierProfileIdentity),
]).describe('A tier profile\'s code, name, description, sources and layout, the whole of it. 422 PLATFORM_TIER_PROFILE_INVALID when the layout can\'t be used: on EQUAL_GROUPS, lastTierMax set other than exactly when lastTier is CAPPED; on RANGES, ranges out of tier order, with a gap or an overlap, open before the last tier, or ordered by ODDS first.');
export type PlatformTierProfileWriteRequest = z.infer<typeof PlatformTierProfileWriteRequestSchema>;

export const PlatformTierProfileDtoSchema = z.discriminatedUnion('type', [
  EqualGroupsLayoutSchema.extend(TierProfileIdentity).extend(SavedProfile),
  RangesLayoutSchema.extend(TierProfileIdentity).extend(SavedProfile),
]).describe('A tier layout each sport league can name: a new event of the league starts with its tiers, and auto-tiering puts the field in order by the profile\'s sources, then fills the tiers: EQUAL_GROUPS, tierSize in each tier but the last (a field too small to reach the last tier is split evenly); RANGES, each participant in the tier whose range holds their seed or rank.');
export type PlatformTierProfileDto = z.infer<typeof PlatformTierProfileDtoSchema>;

export const PlatformTierProfileListResponseSchema = z.object({
  platformTierProfiles: z.array(PlatformTierProfileDtoSchema).describe('Every tier profile, by name.'),
}).describe('Every tier profile.');
export type PlatformTierProfileListResponse = z.infer<typeof PlatformTierProfileListResponseSchema>;

export const PlatformTierProfileResponseSchema = z.object({
  platformTierProfile: PlatformTierProfileDtoSchema,
}).describe('One tier profile.');
export type PlatformTierProfileResponse = z.infer<typeof PlatformTierProfileResponseSchema>;

// --- Pricing profiles -------------------------------------------------------

const PlatformPricingProfileWriteRequestSchema = BudgetPricingProfileSchema.extend({
  code: ProfileCodeSchema,
  name: ProfileNameSchema,
  description: ProfileDescriptionSchema,
  sources: ProfileSourcesSchema,
}).describe('A pricing profile\'s code, name, description, sources and values, the whole of it. 422 PLATFORM_PRICING_PROFILE_INVALID when the values contradict each other.');
export type PlatformPricingProfileWriteRequest = z.infer<typeof PlatformPricingProfileWriteRequestSchema>;

export const PlatformPricingProfileDtoSchema = PlatformPricingProfileWriteRequestSchema.extend({
  id: z.uuid(),
  sportLeagueCount: SportLeagueCountSchema,
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
}).describe('A set of budget pricing values each sport league can name: a synced field of the league never priced before is put in order by its sources and priced with its values, and the price dialog offers them.');
export type PlatformPricingProfileDto = z.infer<typeof PlatformPricingProfileDtoSchema>;

export const PlatformPricingProfileListResponseSchema = z.object({
  platformPricingProfiles: z.array(PlatformPricingProfileDtoSchema).describe('Every pricing profile, by name.'),
}).describe('Every pricing profile.');
export type PlatformPricingProfileListResponse = z.infer<typeof PlatformPricingProfileListResponseSchema>;

export const PlatformPricingProfileResponseSchema = z.object({
  platformPricingProfile: PlatformPricingProfileDtoSchema,
}).describe('One pricing profile.');
export type PlatformPricingProfileResponse = z.infer<typeof PlatformPricingProfileResponseSchema>;

// --- Scoring profiles (#2027) ----------------------------------------------

export const PlatformScoringProfileWeightDtoSchema = z.object({
  stat: z.enum(SportStat).describe('The stat counted.'),
  points: z.number().int().describe('Points earned for every perUnits of the stat.'),
  perUnits: z.number().int().min(1).describe('How many of the stat earn the points: 1 for "per touchdown", 10 for "per 10 yards".'),
}).describe('One stat a scoring profile counts.');

const PlatformScoringProfileDtoSchema = z.object({
  id: z.uuid(),
  code: ProfileCodeSchema,
  description: z.string().describe('Plain English for agents and root admins: what the composite counts. Commissioners and members read the display strings keyed by the code (scoringProfile.<CODE>.name, .description, .help).'),
  weights: z.array(PlatformScoringProfileWeightDtoSchema).describe('The stats it counts, in the order a box score lists them. A player\'s Game scores the sum over them, rounded down to a whole number.'),
  sportLeagueCount: z.number().int().describe('How many sport leagues score their players by it.'),
}).describe('A composite: how a player\'s Game is scored from their box score. Seeded by migration and never edited in the app; each sport league names one, or none.');
export type PlatformScoringProfileDto = z.infer<typeof PlatformScoringProfileDtoSchema>;

export const PlatformScoringProfileListResponseSchema = z.object({
  platformScoringProfiles: z.array(PlatformScoringProfileDtoSchema).describe('Every scoring profile, by code.'),
}).describe('Every scoring profile.');
export type PlatformScoringProfileListResponse = z.infer<typeof PlatformScoringProfileListResponseSchema>;

// --- Rating profiles (#2028) ----------------------------------------------

const RatingProfileNumbersShape = {
  gamesCounted: z.number().int().min(RATING_PROFILE_GAMES_COUNTED_RANGE.min).max(RATING_PROFILE_GAMES_COUNTED_RANGE.max)
    .describe('How many of the team\'s latest completed Games a rating looks at, across Seasons, test slots skipped.'),
  lowestDropped: z.number().int().min(RATING_PROFILE_LOWEST_DROPPED_RANGE.min).max(RATING_PROFILE_LOWEST_DROPPED_RANGE.max)
    .describe('How many of the lowest values in that window are dropped before averaging; fewer than gamesCounted.'),
  baselineFillPercent: z.number().int().min(RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE.min).max(RATING_PROFILE_BASELINE_FILL_PERCENT_RANGE.max)
    .describe('When the team has played fewer than gamesCounted Games, each missing Game counts as this percent of the position\'s baseline rating.'),
};

const PlatformRatingProfileDtoSchema = z.object({
  id: z.uuid(),
  code: ProfileCodeSchema,
  description: z.string().describe('Plain English for agents and root admins: what the profile counts. Screens read the display strings keyed by the code (ratingProfile.<CODE>.name).'),
  ...RatingProfileNumbersShape,
  sportLeagueCount: z.number().int().describe('How many sport leagues rate their players by it.'),
}).describe('How a player is rated (#2028): the average of their scores in their team\'s latest completed Games, the lowest dropped, a short history filled with the position\'s baseline. Seeded by migration and never edited (#2364). Each sport league names one, or none.');
export type PlatformRatingProfileDto = z.infer<typeof PlatformRatingProfileDtoSchema>;

export const PlatformRatingProfileListResponseSchema = z.object({
  platformRatingProfiles: z.array(PlatformRatingProfileDtoSchema).describe('Every rating profile, by code.'),
}).describe('Every rating profile.');
export type PlatformRatingProfileListResponse = z.infer<typeof PlatformRatingProfileListResponseSchema>;

// --- Lock profiles (#3077, #3080) -------------------------------------------

const PlatformLockProfileDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The profile\'s key, such as STANDARD or EARLY_START: migrations and test data find it by this.'),
  description: z.string().describe('Plain English for agents and root admins: when it locks and why.'),
  leadMinutes: z.number().int().describe('How many minutes before a start fed with its time of day entries and picks close.'),
  fallbackDaysBefore: z.number().int().describe('For a start fed as a day only, or a slot dated only by its window: how many days before that day the lock falls (0 = the same day).'),
  fallbackMinuteOfDay: z.number().int().describe('And at what time of day, in minutes after midnight in the sport league\'s own time zone (720 = noon).'),
  sportLeagueCount: z.number().int().describe('How many sport leagues lock by it.'),
}).describe('How a sport league\'s lock times are worked out (#3077, epic #3074): when entries and picks close, apart from the feed\'s start. Seeded by migration and never edited; each sport league names one.');
export type PlatformLockProfileDto = z.infer<typeof PlatformLockProfileDtoSchema>;

const PlatformLockProfileListResponseSchema = z.object({
  platformLockProfiles: z.array(PlatformLockProfileDtoSchema).describe('Every lock profile, by code.'),
}).describe('Every lock profile.');
export type PlatformLockProfileListResponse = z.infer<typeof PlatformLockProfileListResponseSchema>;

// --- Points and championship profiles (#2035, #2483) ---------------------------

const PlatformPointsProfileDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The profile\'s key, such as STANDARD: migrations and display strings (pointsProfile.<CODE>.name) find it by this.'),
  kind: z.enum(PointsProfileKind).describe('TABLE: each place\'s points from `places`, then `pointsAfterTable` for every place after them. FIELD_BEATEN: one point per entry finished behind, plus one.'),
  pointsAfterTable: z.number().int().describe('A TABLE profile\'s points for every place after `places`: 5 on Standard, else 0.'),
  places: z.array(PointsProfilePlaceDtoSchema).describe('A TABLE profile\'s places, 1st first; empty for FIELD_BEATEN.'),
}).describe('A platform points profile (#2035): what each finishing place earns in cups and the championship. Seeded by migration and never edited (#2364); a league picks one in its championship settings. A league\'s own custom points are not platform profiles and are not listed.');
export type PlatformPointsProfileDto = z.infer<typeof PlatformPointsProfileDtoSchema>;

export const PlatformPointsProfileListResponseSchema = z.object({
  platformPointsProfiles: z.array(PlatformPointsProfileDtoSchema).describe('Every platform points profile, by code.'),
}).describe('Every platform points profile.');
export type PlatformPointsProfileListResponse = z.infer<typeof PlatformPointsProfileListResponseSchema>;

const PlatformChampionshipProfileDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The profile\'s key, such as ALL_CONTESTS: migrations and display strings (championshipProfile.<CODE>.name) find it by this.'),
  counting: z.enum(ChampionshipCounting).describe('Which finishes the championship counts: every contest\'s (ALL_FINISHES), or only those of contests that count in a sports league cup (CUP_CONTESTS).'),
}).describe('A championship profile (#2035): which finishes a league championship counts. Seeded by migration and never edited (#2364); a league picks one in its championship settings.');
export type PlatformChampionshipProfileDto = z.infer<typeof PlatformChampionshipProfileDtoSchema>;

export const PlatformChampionshipProfileListResponseSchema = z.object({
  platformChampionshipProfiles: z.array(PlatformChampionshipProfileDtoSchema).describe('Every championship profile, by code.'),
}).describe('Every championship profile.');
export type PlatformChampionshipProfileListResponse = z.infer<typeof PlatformChampionshipProfileListResponseSchema>;

registerSchema('PlatformTierProfileWriteRequest', PlatformTierProfileWriteRequestSchema);
registerSchema('PlatformTierProfileDto', PlatformTierProfileDtoSchema);
registerSchema('PlatformTierProfileListResponse', PlatformTierProfileListResponseSchema);
registerSchema('PlatformTierProfileResponse', PlatformTierProfileResponseSchema);
registerSchema('PlatformPricingProfileWriteRequest', PlatformPricingProfileWriteRequestSchema);
registerSchema('PlatformPricingProfileDto', PlatformPricingProfileDtoSchema);
registerSchema('PlatformPricingProfileListResponse', PlatformPricingProfileListResponseSchema);
registerSchema('PlatformPricingProfileResponse', PlatformPricingProfileResponseSchema);
registerSchema('BudgetPricingProfile', BudgetPricingProfileSchema);
registerSchema('PlatformScoringProfileWeightDto', PlatformScoringProfileWeightDtoSchema);
registerSchema('PlatformScoringProfileDto', PlatformScoringProfileDtoSchema);
registerSchema('PlatformScoringProfileListResponse', PlatformScoringProfileListResponseSchema);
registerSchema('PlatformRatingProfileDto', PlatformRatingProfileDtoSchema);
registerSchema('PlatformRatingProfileListResponse', PlatformRatingProfileListResponseSchema);
registerSchema('PlatformLockProfileDto', PlatformLockProfileDtoSchema);
registerSchema('PlatformLockProfileListResponse', PlatformLockProfileListResponseSchema);
registerSchema('PlatformPointsProfileDto', PlatformPointsProfileDtoSchema);
registerSchema('PlatformPointsProfileListResponse', PlatformPointsProfileListResponseSchema);
registerSchema('PlatformChampionshipProfileDto', PlatformChampionshipProfileDtoSchema);
registerSchema('PlatformChampionshipProfileListResponse', PlatformChampionshipProfileListResponseSchema);

// A tier profile's layouts, named so its form reads their bounds from the generated schemas (#3162 D3).
registerSchema('TierRange', TierRangeSchema);
registerSchema('EqualGroupsLayout', EqualGroupsLayoutSchema);

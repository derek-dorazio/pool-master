/**
 * A contest's or template's scoring as the API sends it (#2018): its scoring definition and, for a
 * participant-scored contest, its typed settings; with the bounds of each setting, so a form
 * offers what the API takes and holds no scoring numbers of its own.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { ScoringDefinition } from '@poolmaster/contract';
import {
  ContestScoringRequestSchema,
  ContestScoringSettingsSchema,
  CorrectPickSettingsSchema,
  FinishPositionPointsSettingsSchema,
  KnockoutRoundPointsSettingsSchema,
} from '../domain/contest-scoring';

/**
 * Each contest type's scoring, as the configuration of that type carries it (#3379): a contest's
 * rules and its scoring are one value typed by contest type, so no answer pairs a type with a
 * scoring it cannot take.
 */
/** A roster contest's scoring: a participant scoring definition with its settings. */
export const RosterScoringDtoSchema = ContestScoringSettingsSchema;

/** A bracket's scoring: knockout round points, with its settings. */
export const BracketScoringDtoSchema = z.object({
  scoringDefinition: z.literal(ScoringDefinition.KNOCKOUT_ROUND_POINTS),
  settings: KnockoutRoundPointsSettingsSchema,
}).describe('A bracket\'s scoring: knockout round points, with what a win scores in each round.');

/** A pick'em's scoring: correct picks, with what one scores and names. */
export const PickEmScoringDtoSchema = z.object({
  scoringDefinition: z.literal(ScoringDefinition.CORRECT_PICK),
  settings: CorrectPickSettingsSchema,
}).describe('A pick\'em\'s scoring: correct picks, with what one scores and names.');

/** A survivor's scoring: correct picks, which take no settings, since it scores survival, not points. */
export const SurvivorScoringDtoSchema = z.object({
  scoringDefinition: z.literal(ScoringDefinition.CORRECT_PICK),
}).describe('A survivor\'s scoring: correct picks, with no settings; it scores survival, not points.');

/** A squares grid's scoring: a box wins a period, which takes no settings. */
export const SquaresScoringDtoSchema = z.object({
  scoringDefinition: z.literal(ScoringDefinition.SQUARES_PERIOD_WIN),
}).describe('A squares grid\'s scoring: a box wins a period; it takes no settings.');

/** Any contest type's scoring: what a form's draft holds before it knows the type. */
const ContestScoringDtoSchema = z.union([
  RosterScoringDtoSchema,
  PickEmScoringDtoSchema,
  SurvivorScoringDtoSchema,
  SquaresScoringDtoSchema,
]).describe('How a contest scores, as its contest type takes it: a participant scoring definition with its settings (a golf to-par total, finish-place points, knockout round points), CORRECT_PICK with a pick\'em\'s settings, CORRECT_PICK with none for a survivor, or SQUARES_PERIOD_WIN for squares.');
export type ContestScoringDto = z.infer<typeof ContestScoringDtoSchema>;

const boundsSchema = (what: string) => z.object({
  min: z.number().int().describe('The lowest value taken.'),
  max: z.number().int().describe('The highest value taken.'),
}).describe(`The range of ${what}.`);

export const ContestScoringBoundsDtoSchema = z.object({
  placePoints: boundsSchema('what one finishing place scores'),
  didNotFinishPoints: boundsSchema('what a runner that did not finish scores'),
  pointsPerWin: boundsSchema('what a win in the first covered round scores'),
  roundMultiplier: boundsSchema('what each later round multiplies a win by'),
  upsetBonusPerSeed: boundsSchema('what each seed of difference adds to an upset'),
}).describe('The bounds of each scoring setting a commissioner may change (#2018), the same ones the API checks.');
export type ContestScoringBoundsDto = z.infer<typeof ContestScoringBoundsDtoSchema>;

registerSchema('ContestScoringDto', ContestScoringDtoSchema);
registerSchema('ContestScoringBoundsDto', ContestScoringBoundsDtoSchema);
// The scoring a commissioner sends, named so the web types its draft with the SDK's own (#3162 D3).
registerSchema('ContestScoringRequest', ContestScoringRequestSchema);

// The scoring settings a form edits, named so it reads their bounds from the generated schemas (#3162 D3).
registerSchema('FinishPositionPointsSettings', FinishPositionPointsSettingsSchema);
registerSchema('KnockoutRoundPointsSettings', KnockoutRoundPointsSettingsSchema);
registerSchema('CorrectPickSettings', CorrectPickSettingsSchema);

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

export const ContestScoringDtoSchema = z.union([
  ContestScoringSettingsSchema,
  z.object({
    scoringDefinition: z.literal(ScoringDefinition.CORRECT_PICK),
    settings: CorrectPickSettingsSchema.nullable().describe('A pick\'em\'s settings; null for a survivor, which scores survival, not points.'),
  }),
  z.object({ scoringDefinition: z.literal(ScoringDefinition.SQUARES_PERIOD_WIN) }),
]).describe('How a contest scores: a participant scoring definition with its settings (a golf to-par total, finish-place points, knockout round points), CORRECT_PICK (a pick\'em with its settings, a survivor with none), or SQUARES_PERIOD_WIN (squares), which takes no settings.');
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

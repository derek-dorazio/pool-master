import { ContestType } from '@poolmaster/contract';
import { contestFormPart } from '../contest-form-part';
import type { ContestRulesModule } from './rules-module';

/**
 * A bracket (#721): every game of the event is picked, from the first round to the final, and the
 * round points say what each is worth. Its rules carry only the entry limit; the scoring is set apart.
 */
export const bracketRules: ContestRulesModule<typeof ContestType.BRACKET> = {
  part: () => contestFormPart({ shape: {}, values: {}, fields: () => [], said: () => ({ contestType: ContestType.BRACKET }) }),
  preview: (_configuration, pickBasis) => ({ kind: 'games', rules: { contestType: ContestType.BRACKET }, pickBasis }),
  words: (configuration) => configuration,
};

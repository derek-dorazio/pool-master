import { ContestType, describeBracketRules } from '@poolmaster/contract';
import { Text } from '@/features/shared/ui';
import { withEntryLimit, type ContestRulesModule } from './rules-module';

/**
 * A bracket (#721): every game of the event is picked, from the first round to the final, and the
 * round points say what each is worth. Its rules carry only the entry limit; the scoring is set apart.
 */
export const bracketRules: ContestRulesModule<typeof ContestType.BRACKET> = {
  inputs: () => <Text as="p" data-testid="contest-bracket-rules" variant="meta">{describeBracketRules()}</Text>,
  parse: (values) => withEntryLimit(values, { contestType: ContestType.BRACKET }),
  toValues: () => ({}),
  preview: (_configuration, pickBasis) => ({ kind: 'games', screen: 'bracket', rules: { contestType: ContestType.BRACKET }, pickBasis }),
  words: (configuration) => configuration,
};

import { zTieredContestRules } from '@poolmaster/contract/sdk/schemas';
import { ContestType } from '@poolmaster/contract';
import { requestNumberRange } from '@/features/shared/ui';
import { byTierValues, defaultCountedScoresFor, parseByTierRules, type ByTierRanges } from './by-tier-rules';
import { ByTierRulesInputs } from './by-tier-rules-inputs';
import type { ContestRulesModule } from './rules-module';

/** Each field's range, as the tiered rules request schema states it. */
const RANGES: ByTierRanges = {
  picksPerTier: requestNumberRange(zTieredContestRules.shape.picksPerTier),
  countedScores: requestNumberRange(zTieredContestRules.shape.countedScores),
};

/** A tiered contest: picks per tier from the event's field, and the scores that count. */
export const tieredRules: ContestRulesModule<typeof ContestType.TIERED> = {
  inputs: ({ bounds, onChange, participant, tierCount, values }) => (
    <ByTierRulesInputs bounds={bounds} onChange={onChange} participant={participant} ranges={RANGES} tierCount={tierCount} values={values} />
  ),
  parse: (values, { bounds, participant }) => parseByTierRules(ContestType.TIERED, RANGES, values, bounds.tieredRosterChoices, participant),
  toValues: byTierValues,
  preview: (configuration) => ({
    kind: 'roster',
    rules: { contestType: ContestType.TIERED, picksPerTier: configuration.picksPerTier, countedScores: configuration.countedScores },
  }),
  words: (configuration, scoring) => ({ ...configuration, scoring }),
  // "Scores that count" starts at the default for the chosen event's tiers. A preset whose picks
  // per tier the form still holds keeps its own count over the formula.
  followEvent: (values, preset, bounds) => {
    if (preset?.contestType === ContestType.TIERED && String(preset.picksPerTier) === values.picksPerTier) {
      return null;
    }
    const countedScores = defaultCountedScoresFor(values.picksPerTier, bounds.tieredRosterChoices);
    return countedScores === null ? null : { countedScores };
  },
};

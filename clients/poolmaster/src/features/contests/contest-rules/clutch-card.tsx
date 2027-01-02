import { zClutchCardContestRules } from '@poolmaster/contract/sdk/schemas';
import { ContestType } from '@poolmaster/contract';
import { requestNumberRange } from '@/features/shared/ui';
import { playerNoun } from '../contest-sport';
import { byTierValues, parseByTierRules, type ByTierRanges } from './by-tier-rules';
import { ByTierRulesInputs } from './by-tier-rules-inputs';
import type { ContestRulesModule } from './rules-module';

/** Each field's range, as the Clutch Card rules request schema states it. */
const RANGES: ByTierRanges = {
  picksPerTier: requestNumberRange(zClutchCardContestRules.shape.picksPerTier),
  countedScores: requestNumberRange(zClutchCardContestRules.shape.countedScores),
};

/**
 * A Clutch Card: picks players by tier, as a tiered contest picks its field (#2030), so its
 * fields and errors name players, not the event's participants.
 */
export const clutchCardRules: ContestRulesModule<typeof ContestType.CLUTCH_CARD> = {
  inputs: ({ bounds, onChange, tierCount, values }) => (
    <ByTierRulesInputs bounds={bounds} onChange={onChange} participant={playerNoun()} ranges={RANGES} tierCount={tierCount} values={values} />
  ),
  parse: (values, { bounds }) => parseByTierRules(ContestType.CLUTCH_CARD, RANGES, values, bounds.tieredRosterChoices, playerNoun()),
  toValues: byTierValues,
  // A Clutch Card's pick screen is #2054's: there is no preview of it yet.
  preview: () => null,
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};

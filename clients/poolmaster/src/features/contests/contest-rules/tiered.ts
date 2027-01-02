import { zTieredContestRules } from '@poolmaster/contract/sdk/schemas';
import { ContestType } from '@poolmaster/contract';
import { byTierPart } from './by-tier-rules';
import type { ContestRulesModule } from './rules-module';

/** A tiered contest: picks per tier from the event's field, and the scores that count. */
export const tieredRules: ContestRulesModule<typeof ContestType.TIERED> = {
  part: (start, facts) => byTierPart({ contestType: ContestType.TIERED, facts, participant: facts.participant, shape: zTieredContestRules.shape, start }),
  preview: (configuration) => ({
    kind: 'roster',
    rules: { contestType: ContestType.TIERED, picksPerTier: configuration.picksPerTier, countedScores: configuration.countedScores },
  }),
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};

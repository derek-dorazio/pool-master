import { zClutchCardContestRules } from '@poolmaster/contract/sdk/schemas';
import { ContestType } from '@poolmaster/contract';
import { playerNoun } from '../contest-sport';
import { byTierPart } from './by-tier-rules';
import type { ContestRulesModule } from './rules-module';

/**
 * A Clutch Card: picks players by tier, as a tiered contest picks its field (#2030), so its
 * fields name players, not the event's participants.
 */
export const clutchCardRules: ContestRulesModule<typeof ContestType.CLUTCH_CARD> = {
  part: (start, facts) => byTierPart({ contestType: ContestType.CLUTCH_CARD, facts, participant: playerNoun(), shape: zClutchCardContestRules.shape, start }),
  // A Clutch Card's pick screen is #2054's: there is no preview of it yet.
  preview: () => null,
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};

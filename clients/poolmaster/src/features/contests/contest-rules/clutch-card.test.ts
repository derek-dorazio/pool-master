import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import { parseContestRules } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for six tiers of five. */
const SIX_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: tieredChoices(6, 5) };
const GOLFER = sportVocabulary(Sport.GOLF).participant;

describe('Clutch Card rules', () => {
  const valid = { ...SETUP_RULES_VALUES, picksPerTier: '1', countedScores: '4', maxEntriesPerTeam: '2' };

  it('turns a Clutch Card\'s fields into its own configuration and names players, not the event\'s participants, in its errors', () => {
    expect(parseContestRules(valid, ContestType.CLUTCH_CARD, SIX_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 2 });
    expect(parseContestRules({ ...valid, countedScores: '7' }, ContestType.CLUTCH_CARD, SIX_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 6 players picked.');
  });
});

import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const GOLFER = sportVocabulary(Sport.GOLF).participant;

describe('random draw rules', () => {
  it('turns the picks dealt and the scores that count into random draw rules, and refuses more scores that count than the draw deals', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, picksPerEntry: '5', countedScores: '3' }, ContestType.RANDOM_DRAW, NO_TIERS, GOLFER))
      .toEqual({ configuration: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 5, countedScores: 3, maxEntriesPerSquad: 1 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, picksPerEntry: '2', countedScores: '3' }, ContestType.RANDOM_DRAW, NO_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 2 golfers dealt.');
  });

  it("checks the picks dealt against their range in the rules request schema before a setup brings the API's limits", () => {
    const unbounded: ContestRulesBounds = { limits: null, fixedEntryLimit: null, tieredRosterChoices: [] };
    expect(parseContestRules({ ...SETUP_RULES_VALUES, picksPerEntry: '0' }, ContestType.RANDOM_DRAW, unbounded, GOLFER).error).toBe('Golfers per entry must be between 1 and 12.');
  });
});

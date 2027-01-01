import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

describe('squares rules', () => {
  it('turns the rules fields into squares rules with the box limit, and refuses a limit past the grid', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '5' }, ContestType.SQUARES, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '101' }, ContestType.SQUARES, NO_TIERS, TEAM))
      .toEqual({ configuration: null, error: 'Boxes per entry must be between 1 and 100.' });
    expect(toContestRulesValues({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 4, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '4' });
  });

  it("checks the box limit against its range in the rules request schema before a setup brings the API's limits", () => {
    const unbounded: ContestRulesBounds = { limits: null, fixedEntryLimit: null, tieredRosterChoices: [] };
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '0' }, ContestType.SQUARES, unbounded, TEAM).error).toBe('Boxes per entry must be between 1 and 100.');
  });
});

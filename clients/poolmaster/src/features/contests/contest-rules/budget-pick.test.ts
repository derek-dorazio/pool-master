import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const GOLFER = sportVocabulary(Sport.GOLF).participant;

describe('budget rules', () => {
  const valid = { ...SETUP_RULES_VALUES, picksPerTier: '1', countedScores: '4', maxEntriesPerTeam: '2' };

  it('turns budget fields into budget rules, leaving the salary cap to the event', () => {
    expect(parseContestRules({ ...valid, rosterSize: '6' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER)).toEqual({
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, maxEntriesPerSquad: 2 },
      error: null,
    });
  });

  it('refuses a budget roster outside 3 to 12 golfers, or more scores that count than it holds', () => {
    expect(parseContestRules({ ...valid, rosterSize: '13' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER).error)
      .toBe('Golfers per entry must be between 3 and 12.');
    expect(parseContestRules({ ...valid, rosterSize: '2', countedScores: '2' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER).error)
      .toBe('Golfers per entry must be between 3 and 12.');
    expect(parseContestRules({ ...valid, rosterSize: '3' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 3 golfers picked.');
  });

  it("checks the roster against its range in the rules request schema before a setup brings the API's limits", () => {
    const unbounded: ContestRulesBounds = { limits: null, fixedEntryLimit: null, tieredRosterChoices: [] };
    expect(parseContestRules({ ...valid, rosterSize: '12', countedScores: '4' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBeNull();
    expect(parseContestRules({ ...valid, rosterSize: '13', countedScores: '4' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBe('Golfers per entry must be between 3 and 12.');
    expect(parseContestRules({ ...valid, rosterSize: '2', countedScores: '2' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBe('Golfers per entry must be between 3 and 12.');
  });

  it('fills only the preset\'s own format fields, keeping what the other format holds, and the entry count field as it stands when the preset has no limit', () => {
    const current = { ...valid, picksPerTier: '2', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 5, maxEntriesPerSquad: null }, current))
      .toEqual({ ...current, rosterSize: '6', countedScores: '5', unlimitedEntries: true });
  });
});

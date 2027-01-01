import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const TEAM = sportVocabulary(Sport.BASKETBALL).participant;

describe('bracket rules', () => {
  it('turns the bracket fields into bracket rules carrying only the entry limit', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxEntriesPerTeam: '3' }, ContestType.BRACKET, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.BRACKET, maxEntriesPerSquad: 3 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, unlimitedEntries: true }, ContestType.BRACKET, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.BRACKET, maxEntriesPerSquad: null }, error: null });
  });

  it('fills the entry limit from saved bracket rules, keeping every other format\'s fields', () => {
    const current = { ...SETUP_RULES_VALUES, countedScores: '5', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.BRACKET, maxEntriesPerSquad: null }, current))
      .toEqual({ ...current, maxEntriesPerTeam: '1', unlimitedEntries: true });
  });
});

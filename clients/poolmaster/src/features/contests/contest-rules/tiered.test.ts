import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import { parseContestRules } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';
import { tieredRules } from './tiered';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
/** The API's bounds for six tiers of five. */
const SIX_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: tieredChoices(6, 5) };
const GOLFER = sportVocabulary(Sport.GOLF).participant;

describe('tiered rules', () => {
  const valid = { ...SETUP_RULES_VALUES, picksPerTier: '1', countedScores: '4', maxEntriesPerTeam: '2' };

  it('turns valid fields into the configuration the API takes', () => {
    expect(parseContestRules(valid, ContestType.TIERED, SIX_TIERS, GOLFER)).toEqual({
      configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 2 },
      error: null,
    });
  });

  it('refuses more scores that count than golfers picked, naming the roster size', () => {
    expect(parseContestRules({ ...valid, countedScores: '7' }, ContestType.TIERED, SIX_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 6 golfers picked.');
  });

  it('refuses a picks-per-tier that is not a positive whole number', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '0' }, ContestType.TIERED, NO_TIERS, GOLFER).error).toBe('Picks per tier must be a whole number of at least 1.');
  });

  it('refuses more picks per tier than the API offers for the event\'s smallest tier, naming that size', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '6' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Picks per tier must be between 1 and 5.');
    expect(parseContestRules({ ...valid, picksPerTier: '0' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Picks per tier must be between 1 and 5.');
  });

  it('leaves picks per tier and scores that count to the API while the event\'s tiers are not filled', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '9', countedScores: '40' }, ContestType.TIERED, NO_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 9, countedScores: 40, maxEntriesPerSquad: 2 });
    expect(parseContestRules({ ...valid, countedScores: '0' }, ContestType.TIERED, NO_TIERS, GOLFER).error).toBe('Scores that count must be a whole number of at least 1.');
  });

  it('starts scores that count at the API\'s default for the event\'s tiers, and keeps a preset\'s own count while the form still holds its picks per tier', () => {
    const preset = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 } as const;

    expect(tieredRules.followEvent?.({ ...valid, picksPerTier: '2' }, preset, SIX_TIERS)).toEqual({ countedScores: String(tieredChoices(6, 5)[1]?.countedScoresDefault) });
    expect(tieredRules.followEvent?.(valid, preset, SIX_TIERS)).toBeNull();
    expect(tieredRules.followEvent?.(valid, null, NO_TIERS)).toBeNull();
  });
});

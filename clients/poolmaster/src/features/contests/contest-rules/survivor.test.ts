import { ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

describe('survivor rules', () => {
  const ONE_LIFE = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true } as const;

  it('turns the Lives choice into the survivor rules\' lives and fills it back from the saved rules, and sends nothing while no setup has filled the lives', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorLives: 2 }, ContestType.SURVIVOR, NO_TIERS, TEAM).configuration)
      .toEqual({ contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: true, lives: 2, maxEntriesPerSquad: 1 });
    expect(toContestRulesValues({ ...ONE_LIFE, lives: 2, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, survivorLives: 2 });
    // Saved rules always carry their lives: the form shows the contest's own, never a value of its own.
    expect(toContestRulesValues({ ...ONE_LIFE, maxEntriesPerSquad: 1 }, { ...SETUP_RULES_VALUES, survivorLives: 2 }).survivorLives).toBe(1);
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorLives: null }, ContestType.SURVIVOR, NO_TIERS, TEAM))
      .toEqual({ configuration: null, error: 'Choose a setup to start from.' });
  });

  it('turns the rules fields into survivor rules with the lives, the team reuse setting and the entry limit, and fills them back', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxEntriesPerTeam: '2' }, ContestType.SURVIVOR, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 2 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorReuseTeams: false }, ContestType.SURVIVOR, NO_TIERS, TEAM).configuration)
      .toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false, maxEntriesPerSquad: 1 });
    // Saved rules always carry the reuse setting: the form shows the contest's, whatever it held.
    expect(toContestRulesValues({ ...ONE_LIFE, maxEntriesPerSquad: null }, { ...SETUP_RULES_VALUES, survivorReuseTeams: false }))
      .toEqual({ ...SETUP_RULES_VALUES, survivorReuseTeams: true, unlimitedEntries: true });
    expect(toContestRulesValues({ ...ONE_LIFE, reuseTeamsOnceAllUsed: false, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, survivorReuseTeams: false });
  });
});

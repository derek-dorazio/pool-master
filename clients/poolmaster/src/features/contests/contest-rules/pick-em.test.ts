import { ContestType, PickEmMode, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@/test/rules-bounds';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { SETUP_RULES_VALUES } from '../test/contest-rules-values';
import type { ContestRulesBounds } from './rules-module';

/** The API's bounds for an event with no tiers yet. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

describe("pick'em rules", () => {
  it('turns the mode field into pick\'em rules with no roster size or scores that count', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, pickEmMode: PickEmMode.CONFIDENCE }, ContestType.PICK_EM, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null, maxEntriesPerSquad: 1 }, error: null });
  });

  it('sends a ranked pick\'em\'s top N when the league\'s poll allows it, and refuses one above the poll size', () => {
    const RANKED: ContestRulesBounds = { limits: { ...RULES_LIMITS, rankedTopNMax: 25 }, fixedEntryLimit: null, tieredRosterChoices: [] };
    const ranked = (pickEmRankedTopN: string) => ({ ...SETUP_RULES_VALUES, pickEmRanked: true, pickEmRankedTopN });

    expect(parseContestRules(ranked('10'), ContestType.PICK_EM, RANKED, TEAM))
      .toEqual({ configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 10, maxEntriesPerSquad: 1 }, error: null });
    expect(parseContestRules(ranked('26'), ContestType.PICK_EM, RANKED, TEAM))
      .toEqual({ configuration: null, error: 'Ranked in the top must be between 1 and 25.' });
  });

  it('sends no top N on a league with no poll, even when the form was left ranked', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, pickEmRanked: true, pickEmRankedTopN: '25' }, ContestType.PICK_EM, NO_TIERS, TEAM).configuration)
      .toMatchObject({ rankedTopN: null });
  });

  it('fills the ranked box and its top N from a saved ranked pick\'em', () => {
    expect(toContestRulesValues({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toMatchObject({ pickEmRanked: true, pickEmRankedTopN: '25' });
  });

  it('fills only the mode and entry limit from saved pick\'em rules, keeping the roster fields as they were', () => {
    const current = { ...SETUP_RULES_VALUES, countedScores: '5', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, maxEntriesPerSquad: 2, rankedTopN: null }, current))
      .toEqual({ ...current, pickEmMode: PickEmMode.CONFIDENCE, maxEntriesPerTeam: '2', unlimitedEntries: false });
  });
});

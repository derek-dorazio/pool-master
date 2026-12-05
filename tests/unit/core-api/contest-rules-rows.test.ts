import { ContestType, PickEmMode, SurvivorTeamReuse, type ContestRules } from '@poolmaster/shared/domain';
import { rulesConfigurationCreate, toContestRules, type RulesConfigurationRow } from '../../../packages/core-api/src/adapters/contest-rules-rows';

/** A rules row of `contestType` with no settings rows, to which a test adds its type's one. */
function row(contestType: ContestType, settings: Partial<RulesConfigurationRow> = {}): RulesConfigurationRow {
  return { id: 'rules-1', contestType, tierPicks: null, budgetPick: null, randomDraw: null, pickEm: null, survivor: null, squares: null, ...settings };
}

describe('contest rules rows (#2120)', () => {
  it.each<[string, RulesConfigurationRow, ContestRules]>([
    ['a tiered row its picks per tier and counted scores', row(ContestType.TIERED, { tierPicks: { picksPerTier: 2, countedScores: 4 } }), { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }],
    ['a Clutch Card row its tier picks too', row(ContestType.CLUTCH_CARD, { tierPicks: { picksPerTier: 1, countedScores: 3 } }), { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }],
    ['a budget row its roster size', row(ContestType.BUDGET_PICK, { budgetPick: { rosterSize: 6, countedScores: 4 } }), { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }],
    ['a random draw row its picks per entry', row(ContestType.RANDOM_DRAW, { randomDraw: { picksPerEntry: 3, countedScores: 2 } }), { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }],
    ['a pick\'em row its mode and no top N', row(ContestType.PICK_EM, { pickEm: { mode: PickEmMode.CONFIDENCE, rankedTopN: null } }), { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }],
    ['a ranked pick\'em row its top N', row(ContestType.PICK_EM, { pickEm: { mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 } }), { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 }],
    ['a survivor row its lives and reuse as a yes or no', row(ContestType.SURVIVOR, { survivor: { lives: 2, teamReuse: SurvivorTeamReuse.NEVER } }), { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }],
    ['a squares row its box limit', row(ContestType.SQUARES, { squares: { maxSquaresPerEntry: 10 } }), { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }],
    ['a bracket row no settings', row(ContestType.BRACKET), { contestType: ContestType.BRACKET }],
  ])('reads %s', (_name, stored, rules) => {
    expect(toContestRules(stored)).toEqual(rules);
  });

  it('fails loudly on a row missing its type\'s settings row, never reading a guess', () => {
    expect(() => toContestRules(row(ContestType.TIERED))).toThrow('Rules configuration rules-1 is TIERED but has no settings row');
  });

  it('writes a survivor\'s reuse choice as the stored enum', () => {
    expect(rulesConfigurationCreate({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }))
      .toEqual({ contestType: ContestType.SURVIVOR, survivor: { create: { lives: 1, teamReuse: SurvivorTeamReuse.AGAIN_ONCE_ALL_USED } } });
  });

  it('refuses to write survivor rules without their lives and reuse, which the service writes in', () => {
    expect(() => rulesConfigurationCreate({ contestType: ContestType.SURVIVOR })).toThrow('Survivor rules are stored with their lives and team reuse set');
  });
});

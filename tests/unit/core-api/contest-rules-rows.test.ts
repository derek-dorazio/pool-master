import { ContestType, PickEmMode, SurvivorTeamReuse, type ContestRules } from '@poolmaster/shared/domain';
import { replaceRules, rulesConfigurationCreate, toContestRules, type RulesConfigurationRow } from '../../../packages/core-api/src/adapters/contest-rules-rows';
import { asOwnerClient } from '../../support/prisma-double';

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
    expect(rulesConfigurationCreate('TEMPLATE', { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }))
      .toEqual({ kind: 'TEMPLATE', contestType: ContestType.SURVIVOR, survivor: { create: { lives: 1, teamReuse: SurvivorTeamReuse.AGAIN_ONCE_ALL_USED } } });
  });

  it.each([ContestType.CLUTCH_CARD, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW, ContestType.PICK_EM, ContestType.SURVIVOR, ContestType.SQUARES])(
    'fails loudly on a %s row with no settings row of its type, never reading a guess',
    (contestType) => {
      expect(() => toContestRules(row(contestType))).toThrow(`Rules configuration rules-1 is ${contestType} but has no settings row`);
    },
  );

  it.each<[string, ContestRules, Record<string, unknown>]>([
    ['a tiered contest its tier picks', { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }, { tierPicks: { create: { picksPerTier: 2, countedScores: 4 } } }],
    ['a Clutch Card contest its tier picks too', { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }, { tierPicks: { create: { picksPerTier: 1, countedScores: 3 } } }],
    ['a budget contest its roster size', { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, { budgetPick: { create: { rosterSize: 6, countedScores: 4 } } }],
    ['a random draw its picks per entry', { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }, { randomDraw: { create: { picksPerEntry: 3, countedScores: 2 } } }],
    ['a pick\'em its mode and top N', { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 }, { pickEm: { create: { mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 } } }],
    ['a survivor that never reuses a team NEVER', { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }, { survivor: { create: { lives: 2, teamReuse: SurvivorTeamReuse.NEVER } } }],
    ['a squares contest its box limit', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, { squares: { create: { maxSquaresPerEntry: 10 } } }],
    ['a bracket no settings row', { contestType: ContestType.BRACKET }, {}],
  ])('writes for %s', (_name, rules, settings) => {
    expect(rulesConfigurationCreate('CONTEST', rules)).toEqual({ kind: 'CONTEST', contestType: rules.contestType, ...settings });
  });

  describe('replaceRules', () => {
    /** A transaction double recording each settings table it deletes from and the configuration update. */
    function transaction() {
      const calls: string[] = [];
      const table = (name: string) => ({ deleteMany: jest.fn(async () => { calls.push(`delete ${name}`); return { count: 1 }; }) });
      const update = jest.fn(async () => { calls.push('update configuration'); return {}; });
      const tx = {
        contestRulesTierPicks: table('tierPicks'),
        contestRulesBudgetPick: table('budgetPick'),
        contestRulesRandomDraw: table('randomDraw'),
        contestRulesPickEm: table('pickEm'),
        contestRulesSurvivor: table('survivor'),
        contestRulesSquares: table('squares'),
        contestRulesConfiguration: { update },
      };
      return { tx: asOwnerClient<'contests'>(tx), calls, update };
    }

    it.each<{ name: string; rules: ContestRules; deletes: string[]; settings: Record<string, unknown> }>([
      { name: 'a tiered contest', rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }, deletes: ['tierPicks'], settings: { tierPicks: { create: { picksPerTier: 2, countedScores: 4 } } } },
      { name: 'a Clutch Card contest', rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }, deletes: ['tierPicks'], settings: { tierPicks: { create: { picksPerTier: 1, countedScores: 3 } } } },
      { name: 'a budget contest', rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, deletes: ['budgetPick'], settings: { budgetPick: { create: { rosterSize: 6, countedScores: 4 } } } },
      { name: 'a random draw', rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }, deletes: ['randomDraw'], settings: { randomDraw: { create: { picksPerEntry: 3, countedScores: 2 } } } },
      { name: 'a pick\'em', rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }, deletes: ['pickEm'], settings: { pickEm: { create: { mode: PickEmMode.CONFIDENCE, rankedTopN: null } } } },
      { name: 'a survivor', rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }, deletes: ['survivor'], settings: { survivor: { create: { lives: 1, teamReuse: SurvivorTeamReuse.AGAIN_ONCE_ALL_USED } } } },
      { name: 'a squares contest', rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5 }, deletes: ['squares'], settings: { squares: { create: { maxSquaresPerEntry: 5 } } } },
      { name: 'a bracket, which has no settings row', rules: { contestType: ContestType.BRACKET }, deletes: [], settings: {} },
    ])('deletes only $name\'s settings row and writes the new one under the configuration keyed by its id, kind and type', async ({ rules, deletes, settings }) => {
      const { tx, calls, update } = transaction();

      await replaceRules(tx, 'TEMPLATE', 'rules-1', rules);

      expect(calls).toEqual([...deletes.map((table) => `delete ${table}`), 'update configuration']);
      expect(update).toHaveBeenCalledWith({ where: { id_kind_contestType: { id: 'rules-1', kind: 'TEMPLATE', contestType: rules.contestType } }, data: settings });
    });
  });
});

import type { PrismaClient } from '@prisma/client';
import { ContestType, PickEmMode, SurvivorTeamReuse, type ContestRules } from '@poolmaster/shared/domain';
import { readContestRules, readOneContestRules, rulesConfigurationCreate } from '../../../packages/core-api/src/adapters/contest-rules-rows';

type Table = 'contestRulesTierPicks' | 'contestRulesBudgetPick' | 'contestRulesRandomDraw' | 'contestRulesPickEm' | 'contestRulesSurvivor' | 'contestRulesSquares';

/** The six settings tables in memory, holding these rows, recording which tables were read. Test code only. */
function settingsTables(rows: Partial<Record<Table, Record<string, unknown>[]>>) {
  const reads: Table[] = [];
  const table = (name: Table) => ({
    findMany: async ({ where }: { where: { configurationId: { in: string[] } } }) => {
      reads.push(name);
      return (rows[name] ?? []).filter((row) => where.configurationId.in.includes(row['configurationId'] as string));
    },
  });
  const db = {
    contestRulesTierPicks: table('contestRulesTierPicks'),
    contestRulesBudgetPick: table('contestRulesBudgetPick'),
    contestRulesRandomDraw: table('contestRulesRandomDraw'),
    contestRulesPickEm: table('contestRulesPickEm'),
    contestRulesSurvivor: table('contestRulesSurvivor'),
    contestRulesSquares: table('contestRulesSquares'),
  } as unknown as PrismaClient;
  return { db, reads };
}

describe('contest rules rows (#2120)', () => {
  it.each<[string, ContestType, Partial<Record<Table, Record<string, unknown>[]>>, ContestRules]>([
    ['a tiered row its picks per tier and counted scores', ContestType.TIERED, { contestRulesTierPicks: [{ configurationId: 'rules-1', picksPerTier: 2, countedScores: 4 }] }, { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }],
    ['a Clutch Card row its tier picks too', ContestType.CLUTCH_CARD, { contestRulesTierPicks: [{ configurationId: 'rules-1', picksPerTier: 1, countedScores: 3 }] }, { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }],
    ['a budget row its roster size', ContestType.BUDGET_PICK, { contestRulesBudgetPick: [{ configurationId: 'rules-1', rosterSize: 6, countedScores: 4 }] }, { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }],
    ['a random draw row its picks per entry', ContestType.RANDOM_DRAW, { contestRulesRandomDraw: [{ configurationId: 'rules-1', picksPerEntry: 3, countedScores: 2 }] }, { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }],
    ['a pick\'em row its mode', ContestType.PICK_EM, { contestRulesPickEm: [{ configurationId: 'rules-1', mode: PickEmMode.CONFIDENCE }] }, { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE }],
    ['a survivor row its lives and reuse as a yes or no', ContestType.SURVIVOR, { contestRulesSurvivor: [{ configurationId: 'rules-1', lives: 2, teamReuse: SurvivorTeamReuse.NEVER }] }, { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }],
    ['a squares row its box limit', ContestType.SQUARES, { contestRulesSquares: [{ configurationId: 'rules-1', maxSquaresPerEntry: 10 }] }, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }],
    ['a bracket row no settings', ContestType.BRACKET, {}, { contestType: ContestType.BRACKET }],
  ])('reads %s', async (_name, contestType, rows, rules) => {
    await expect(readOneContestRules(settingsTables(rows).db, { rulesConfigurationId: 'rules-1', contestType })).resolves.toEqual(rules);
  });

  it('reads only the settings tables the owners\' contest types use, once each however many owners, and none for a bracket', async () => {
    const { db, reads } = settingsTables({
      contestRulesTierPicks: [{ configurationId: 'tiered', picksPerTier: 2, countedScores: 4 }, { configurationId: 'clutch', picksPerTier: 1, countedScores: 3 }],
      contestRulesPickEm: [{ configurationId: 'pick-em', mode: PickEmMode.STRAIGHT_UP }],
    });

    const rules = await readContestRules(db, [
      { rulesConfigurationId: 'tiered', contestType: ContestType.TIERED },
      { rulesConfigurationId: 'clutch', contestType: ContestType.CLUTCH_CARD },
      { rulesConfigurationId: 'pick-em', contestType: ContestType.PICK_EM },
      { rulesConfigurationId: 'bracket', contestType: ContestType.BRACKET },
    ]);

    expect([...reads].sort((a, b) => a.localeCompare(b))).toEqual(['contestRulesPickEm', 'contestRulesTierPicks']);
    expect(Object.fromEntries(rules)).toEqual({
      tiered: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 },
      clutch: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 },
      'pick-em': { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP },
      bracket: { contestType: ContestType.BRACKET },
    });
  });

  it('fails loudly on rules missing their type\'s settings row, never reading a guess', async () => {
    await expect(readOneContestRules(settingsTables({}).db, { rulesConfigurationId: 'rules-1', contestType: ContestType.TIERED }))
      .rejects.toThrow('Rules configuration rules-1 is TIERED but has no settings row');
  });

  it('writes a survivor\'s reuse choice as the stored enum', () => {
    expect(rulesConfigurationCreate({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }))
      .toEqual({ contestType: ContestType.SURVIVOR, survivor: { create: { lives: 1, teamReuse: SurvivorTeamReuse.AGAIN_ONCE_ALL_USED } } });
  });

  it('refuses to write survivor rules without their lives and reuse, which the service writes in', () => {
    expect(() => rulesConfigurationCreate({ contestType: ContestType.SURVIVOR })).toThrow('Survivor rules are stored with their lives and team reuse set');
  });
});

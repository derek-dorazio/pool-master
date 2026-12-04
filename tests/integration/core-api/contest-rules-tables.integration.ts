/**
 * The contest rules tables (#2120), in real Postgres: the database holds each settings row to its
 * own contest types and ranges, a template to rules of its own contest type, and the template API
 * answers a survivor's rules with their lives and team reuse stored. No mocks.
 */
import { expect } from '@jest/globals';
import { ContestType, PickEmMode, SurvivorTeamReuse } from '@poolmaster/shared/domain';
import { ContestConfigTemplateResponseSchema, type ContestConfigTemplateResponse } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { newRulesConfigurationId, restoreTemplateRules, storedRulesOf, testRules } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** Writes a rules row of `contestType` holding these settings rows; the promise the database answers. */
function rulesRow(contestType: ContestType, settings: object) {
  return getPrisma().contestRulesConfiguration.create({ data: { contestType, ...settings } });
}

describe('the contest rules tables refuse settings their contest type does not have (#2120)', () => {
  it.each<[string, ContestType, object]>([
    ['tier picks on a budget contest', ContestType.BUDGET_PICK, { tierPicks: { create: { picksPerTier: 1, countedScores: 1 } } }],
    ['a budget roster on a tiered contest', ContestType.TIERED, { budgetPick: { create: { rosterSize: 6, countedScores: 4 } } }],
    ['a draw on a tiered contest', ContestType.TIERED, { randomDraw: { create: { picksPerEntry: 2, countedScores: 1 } } }],
    ['a pick\'em mode on a survivor contest', ContestType.SURVIVOR, { pickEm: { create: { mode: PickEmMode.STRAIGHT_UP } } }],
    ['survivor lives on a pick\'em contest', ContestType.PICK_EM, { survivor: { create: { lives: 1, teamReuse: SurvivorTeamReuse.NEVER } } }],
    ['a box limit on a bracket contest', ContestType.BRACKET, { squares: { create: { maxSquaresPerEntry: 10 } } }],
  ])('refuses %s', async (_name, contestType, settings) => {
    await expect(rulesRow(contestType, settings)).rejects.toThrow(/_type_check/);
  });

  it.each<[string, ContestType, object]>([
    ['no tier picks', ContestType.TIERED, { tierPicks: { create: { picksPerTier: 0, countedScores: 1 } } }],
    ['a budget roster of 13', ContestType.BUDGET_PICK, { budgetPick: { create: { rosterSize: 13, countedScores: 4 } } }],
    ['a draw of 13', ContestType.RANDOM_DRAW, { randomDraw: { create: { picksPerEntry: 13, countedScores: 1 } } }],
    ['three survivor lives', ContestType.SURVIVOR, { survivor: { create: { lives: 3, teamReuse: SurvivorTeamReuse.NEVER } } }],
    ['a box limit past the grid', ContestType.SQUARES, { squares: { create: { maxSquaresPerEntry: 101 } } }],
  ])('refuses %s, out of its range', async (_name, contestType, settings) => {
    await expect(rulesRow(contestType, settings)).rejects.toThrow(/_range_check/);
  });

  it('refuses a template pointing at rules of another contest type, and an entries-per-team limit below 1', async () => {
    const prisma = getPrisma();
    const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED } });
    const template = async (rulesConfigurationId: string, maxEntriesPerSquad: number | null) => prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma),
        rulesConfigurationId,
        maxEntriesPerSquad,
        sportLeagueId: seeded.sportLeagueId, coverageMode: seeded.coverageMode, contestType: ContestType.TIERED,
        templateKey: `rules-refused-${seeded.id}`, name: 'Refused', description: 'Refused', sortOrder: 99,
      },
    });

    await expect(template(await newRulesConfigurationId(prisma, testRules(ContestType.BUDGET_PICK)), null)).rejects.toThrow(/Foreign key constraint/);
    await expect(template(await newRulesConfigurationId(prisma, testRules(ContestType.TIERED)), 0)).rejects.toThrow(/max_entries_per_squad_check/);
  });
});

describe('a survivor template\'s rules through the template API (#2120)', () => {
  it('stores and answers one life and teams usable again once all are used when the admin names neither', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ displayName: 'Survivor Rules Admin', isRootAdmin: true });
    const survivor = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.SURVIVOR } });
    const before = await storedRulesOf(prisma, survivor.rulesConfigurationId);

    try {
      const response = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/contest-config-templates/${survivor.id}`,
        headers: rootAdmin.headers,
        payload: { configuration: { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false } },
      });
      expect(response.statusCode).toBe(200);
      const cleared = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/contest-config-templates/${survivor.id}`,
        headers: rootAdmin.headers,
        payload: { configuration: { contestType: ContestType.SURVIVOR } },
      });

      expect(cleared.statusCode).toBe(200);
      expect(ContestConfigTemplateResponseSchema.safeParse(cleared.json()).success).toBe(true);
      expect(cleared.json<ContestConfigTemplateResponse>().template.configuration)
        .toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: null });
      await expect(storedRulesOf(prisma, survivor.rulesConfigurationId)).resolves.toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true });
    } finally {
      await restoreTemplateRules(prisma, survivor.id, { ...before, maxEntriesPerSquad: survivor.maxEntriesPerSquad });
    }
  });
});

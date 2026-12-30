/**
 * The contest rules tables (#2120), in real Postgres: the database holds each settings row to its
 * own contest types and ranges, a template to rules of its own contest type, and the template API
 * answers a survivor's rules with their lives and team reuse stored. No mocks.
 */
import { asOwnerTransaction } from '../../support/prisma-double';
import { expect } from '@jest/globals';
import { ContestType, PickEmMode, ScoringDefinition, SurvivorTeamReuse, type ContestRules } from '@poolmaster/shared/domain';
import { ContestConfigTemplateResponseSchema, type ContestConfigTemplateResponse } from '@poolmaster/shared/dto';
import { randomUUID } from 'node:crypto';
import { contestOnEvents } from '../../support/contest-rows';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { replaceRules } from '../../../packages/core-api/src/adapters/contest-rules-rows';
import { newRulesConfigurationId, newTemplateRulesConfigurationId, restoreTemplateRules, storedRulesOf, testRules } from '../../support/rules-configuration';
import { newScoringConfigurationId, newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { ContestConfigurationRows, TemplateConfigurationRows } from '../../../packages/core-api/src/adapters/configuration-rows';
import { asOwnerClient } from '../../support/prisma-double';
import { leftoverConfigurationRowIds } from '../../support/leftover-configuration-rows';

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
  return getPrisma().contestRulesConfiguration.create({ data: { kind: 'CONTEST', contestType, ...settings } });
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
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        rulesConfigurationId,
        maxEntriesPerSquad,
        sportLeagueId: seeded.sportLeagueId, coverageMode: seeded.coverageMode, contestType: ContestType.TIERED,
        templateKey: `rules-refused-${seeded.id}`, name: 'Refused', description: 'Refused', sortOrder: 99,
      },
    });

    await expect(template(await newTemplateRulesConfigurationId(prisma, testRules(ContestType.BUDGET_PICK)), null)).rejects.toThrow(/Foreign key constraint/);
    await expect(template(await newTemplateRulesConfigurationId(prisma, testRules(ContestType.TIERED)), 0)).rejects.toThrow(/max_entries_per_squad_check/);
  });
});

describe('a template\'s rules and scoring rows and a contest\'s are never the same rows (#4044)', () => {
  const keys = ['rulesConfigurationId', 'scoringConfigurationId'] as const;
  const seededTemplate = () => getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED }, orderBy: { id: 'asc' } });

  /** A contest whose configuration points at these rows; the promise the database answers. */
  async function contestOn(rows: { rulesConfigurationId: string; scoringConfigurationId: string }) {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RK${suffix.toUpperCase()}`, name: `Row Kinds ${suffix}`, iconKey: 'TROPHY' } });
    const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [])), name: `Row Kinds ${suffix}`, status: 'DRAFT', contestType: ContestType.TIERED } });
    return prisma.contestConfiguration.create({ data: { contestId: contest.id, templateId: (await seededTemplate()).id, ...rows } });
  }

  const contestRowIds = async () => ({
    rulesConfigurationId: await newRulesConfigurationId(getPrisma(), testRules(ContestType.TIERED)),
    scoringConfigurationId: await newScoringConfigurationId(getPrisma()),
  });
  const templateRowIds = async () => ({
    rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules(ContestType.TIERED)),
    scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
  });

  it.each(keys)('refuses a contest whose %s is a template\'s row', async (key) => {
    const template = await seededTemplate();

    await expect(contestOn({ ...await contestRowIds(), [key]: template[key] })).rejects.toThrow(/Foreign key constraint/);
  });

  it.each(keys)('refuses a template whose %s is a contest\'s row', async (key) => {
    const contest = await contestOn(await contestRowIds());
    const template = await seededTemplate();

    await expect(getPrisma().contestConfigTemplate.update({ where: { id: template.id }, data: { [key]: contest[key] } })).rejects.toThrow(/Foreign key constraint/);
  });

  it('refuses a contest or a template that says it is the other kind, and a kind changed on a row that is pointed at', async () => {
    const prisma = getPrisma();
    const contest = await contestOn(await contestRowIds());
    const template = await seededTemplate();

    await expect(prisma.contestConfiguration.update({ where: { id: contest.id }, data: { ...await templateRowIds(), configurationKind: 'TEMPLATE' } })).rejects.toThrow(/contest_configurations_configuration_kind_check/);
    await expect(prisma.contestConfigTemplate.update({ where: { id: template.id }, data: { ...await contestRowIds(), configurationKind: 'CONTEST' } })).rejects.toThrow(/contest_config_templates_configuration_kind_check/);
    await expect(prisma.contestRulesConfiguration.update({ where: { id: template.rulesConfigurationId }, data: { kind: 'CONTEST' } })).rejects.toThrow(/contest_config_templates_configuration_kind_check/);
  });

  describe('each side\'s writer, given the other side\'s rows', () => {
    const newRules = { contestType: ContestType.TIERED, picksPerTier: 3, countedScores: 3 } as const;
    const scoringOf = (id: string) => getPrisma().contestScoringConfiguration.findUniqueOrThrow({ where: { id }, include: { strokesToPar: true, finishPoints: true, gamePoints: true } });

    it.each([
      ['a contest\'s writer on a template\'s rows', ContestConfigurationRows, templateRowIds],
      ['a template\'s writer on a contest\'s rows', TemplateConfigurationRows, contestRowIds],
    ])('refuses %s, leaving them as they were', async (_name, Writer, rowIds) => {
      const prisma = getPrisma();
      const rows = await rowIds();
      const scoringBefore = await scoringOf(rows.scoringConfigurationId);

      // Caught inside a unit of work that commits, so nothing is left to a rollback to put right.
      await prisma.$transaction((tx) => expect(new Writer(asOwnerClient<'contests'>(tx)).replaceRules(rows.rulesConfigurationId, newRules)).rejects.toThrow(/not found/));
      await prisma.$transaction((tx) => expect(new Writer(asOwnerClient<'contests'>(tx)).replaceScoring(rows.scoringConfigurationId, TEST_SCORING)).rejects.toThrow(/not found/));

      await expect(storedRulesOf(prisma, rows.rulesConfigurationId)).resolves.toEqual(testRules(ContestType.TIERED));
      await expect(scoringOf(rows.scoringConfigurationId)).resolves.toEqual(scoringBefore);
    });

    it('[leaves-others] ContestConfigurationRows.delete deletes the contests\' rows it is given and no template\'s row', async () => {
      const prisma = getPrisma();
      const [contestRows, templateRows] = [await contestRowIds(), await templateRowIds()];

      await new ContestConfigurationRows(asOwnerClient<'contests'>(prisma)).delete([contestRows, templateRows]);

      const left = await leftoverConfigurationRowIds(prisma);
      expect(left).not.toEqual(expect.arrayContaining([contestRows.rulesConfigurationId]));
      expect(left).not.toEqual(expect.arrayContaining([contestRows.scoringConfigurationId]));
      expect(left).toEqual(expect.arrayContaining([templateRows.rulesConfigurationId, templateRows.scoringConfigurationId]));
    });
  });
});

describe('replacing a rules configuration\'s settings in place (#2120)', () => {
  it.each<[string, ContestRules]>([
    ['tiered', { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }],
    ['Clutch Card', { contestType: ContestType.CLUTCH_CARD, picksPerTier: 2, countedScores: 3 }],
    ['budget', { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }],
    ['random draw', { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }],
    ['pick\'em', { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }],
    ['survivor', { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }],
    ['squares', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }],
    ['bracket', { contestType: ContestType.BRACKET }],
  ])('stores the new %s settings in place of the old, and reads them back', async (_name, rules) => {
    const prisma = getPrisma();
    const rulesConfigurationId = await newRulesConfigurationId(prisma, testRules(rules.contestType));

    await prisma.$transaction((tx) => replaceRules(asOwnerTransaction<'contests'>(tx), 'CONTEST', rulesConfigurationId, rules));

    await expect(storedRulesOf(prisma, rulesConfigurationId)).resolves.toEqual(rules);
  });

  it('refuses rules of another contest type than the configuration\'s, leaving its settings as they were', async () => {
    const prisma = getPrisma();
    const rulesConfigurationId = await newRulesConfigurationId(prisma, testRules(ContestType.TIERED));

    await expect(prisma.$transaction((tx) => replaceRules(asOwnerTransaction<'contests'>(tx), 'CONTEST', rulesConfigurationId, testRules(ContestType.BUDGET_PICK)))).rejects.toThrow();

    await expect(storedRulesOf(prisma, rulesConfigurationId)).resolves.toEqual(testRules(ContestType.TIERED));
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
        payload: { configuration: { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false, maxEntriesPerSquad: null } },
      });
      expect(response.statusCode).toBe(200);
      const cleared = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/contest-config-templates/${survivor.id}`,
        headers: rootAdmin.headers,
        payload: { configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: null } },
      });

      expect(cleared.statusCode).toBe(200);
      expect(ContestConfigTemplateResponseSchema.safeParse(cleared.json()).success).toBe(true);
      expect(cleared.json<ContestConfigTemplateResponse>().template.configuration)
        .toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: null, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK } });
      await expect(storedRulesOf(prisma, survivor.rulesConfigurationId)).resolves.toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true });
    } finally {
      await restoreTemplateRules(prisma, survivor.id, { ...before, maxEntriesPerSquad: survivor.maxEntriesPerSquad });
    }
  });
});

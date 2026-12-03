/**
 * The pick'em scoring settings migration (#2018, 18b.2b), in real Postgres: every seeded pick'em
 * template's scoring configuration holds a correct-pick row, 1 point a correct pick, with the pick
 * basis its rules' spread flag named; no survivor holds one; the flag is gone from every rules
 * JSON; and the table's checks keep a knockout straight up and a correct pick unmultiplied. No mocks.
 */
import { expect } from '@jest/globals';
import { ContestType, GamePickBasis, ScoringDefinition } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The seeded templates' keys, contest types, rules and correct-pick rows. */
async function seededTemplates() {
  return getPrisma().contestConfigTemplate.findMany({
    select: {
      id: true,
      templateKey: true,
      contestType: true,
      configJson: true,
      scoringConfigurationId: true,
      scoringConfiguration: {
        select: {
          scoringDefinition: true,
          gamePoints: { select: { scoringDefinition: true, pointsPerWin: true, roundMultiplier: true, upsetBonusPerSeed: true, pickBasis: true } },
        },
      },
    },
    orderBy: { templateKey: 'asc' },
  });
}

describe('the pick\'em scoring settings migration', () => {
  it('gives every seeded pick\'em template a correct-pick row worth 1 point a pick, unmultiplied and with no upset bonus', async () => {
    const pickEm = (await seededTemplates()).filter((template) => template.contestType === ContestType.PICK_EM);

    expect(pickEm.length).toBeGreaterThan(0);
    expect(pickEm.filter(({ scoringConfiguration: scoring }) => !(
      scoring.scoringDefinition === ScoringDefinition.CORRECT_PICK
      && scoring.gamePoints?.scoringDefinition === ScoringDefinition.CORRECT_PICK
      && scoring.gamePoints.pointsPerWin === 1
      && scoring.gamePoints.roundMultiplier === 1
      && scoring.gamePoints.upsetBonusPerSeed === 0
    )).map((template) => template.templateKey)).toEqual([]);
  });

  it('carries each switched-off against-the-spread setup across as against the spread, and every other pick\'em as straight up', async () => {
    const pickEm = (await seededTemplates()).filter((template) => template.contestType === ContestType.PICK_EM);

    const againstTheSpread = pickEm
      .filter((template) => template.scoringConfiguration.gamePoints?.pickBasis === GamePickBasis.AGAINST_THE_SPREAD)
      .map((template) => template.templateKey);
    expect(againstTheSpread).toEqual([
      'bowls-pick-em-against-the-spread',
      'conference-championships-pick-em-against-the-spread',
      'nfl-pick-em-against-the-spread',
    ]);
    expect(pickEm.filter((template) => template.scoringConfiguration.gamePoints?.pickBasis === GamePickBasis.STRAIGHT_UP).length)
      .toBe(pickEm.length - againstTheSpread.length);
  });

  it('gives no survivor setup a settings row, since a survivor scores survival rather than points', async () => {
    const survivor = (await seededTemplates()).filter((template) => template.contestType === ContestType.SURVIVOR);

    expect(survivor.length).toBeGreaterThan(0);
    expect(survivor.filter((template) => template.scoringConfiguration.gamePoints !== null).map((template) => template.templateKey)).toEqual([]);
  });

  it('removes the spread flag from every template\'s and contest\'s rules, so the pick basis has one home', async () => {
    const templates = await seededTemplates();
    const configurations = await getPrisma().contestConfiguration.findMany({ select: { id: true, configJson: true } });
    const namesTheFlag = (configJson: unknown) => typeof configJson === 'object' && configJson !== null && 'againstTheSpread' in configJson;

    expect(templates.filter((template) => namesTheFlag(template.configJson)).map((template) => template.templateKey)).toEqual([]);
    expect(configurations.filter((configuration) => namesTheFlag(configuration.configJson)).map((configuration) => configuration.id)).toEqual([]);
  });

  it('refuses a knockout row against the spread, and a correct-pick row with a round multiplier or an upset bonus', async () => {
    const templates = await seededTemplates();
    const pickEm = templates.find((template) => template.contestType === ContestType.PICK_EM);
    const knockout = templates.find((template) => template.scoringConfiguration.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS);
    if (pickEm === undefined || knockout === undefined) throw new Error('fixture: the seeded templates hold a pick\'em and a knockout setup');
    const gamePoints = getPrisma().contestScoringGamePoints;

    await expect(gamePoints.update({ where: { configurationId: knockout.scoringConfigurationId }, data: { pickBasis: GamePickBasis.AGAINST_THE_SPREAD } }))
      .rejects.toThrow(/knockout_straight_up_check/);
    await expect(gamePoints.update({ where: { configurationId: pickEm.scoringConfigurationId }, data: { roundMultiplier: 2 } }))
      .rejects.toThrow(/correct_pick_check/);
    await expect(gamePoints.update({ where: { configurationId: pickEm.scoringConfigurationId }, data: { upsetBonusPerSeed: 1 } }))
      .rejects.toThrow(/correct_pick_check/);
  });
});

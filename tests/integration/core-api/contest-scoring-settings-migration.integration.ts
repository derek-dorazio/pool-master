/**
 * The contest scoring settings migration (#2018, 18b.2a), in real Postgres: every seeded template's
 * scoring configuration carries the definition its contest type and its league's scoring family
 * give it, with exactly that definition's settings row; the JSON source is gone. No mocks.
 */
import { expect } from '@jest/globals';
import { ContestType, PLAYER_PICK_CONTEST_TYPES, ScoringDefinition, ScoringFamily } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The definition a template scores by: a player pick, prediction or squares setup's own, else its league's family's. */
function expectedDefinition(contestType: ContestType, scoringFamily: string): ScoringDefinition {
  if (PLAYER_PICK_CONTEST_TYPES.includes(contestType)) return ScoringDefinition.COMPOSITE_TOTAL;
  if (contestType === ContestType.PICK_EM || contestType === ContestType.SURVIVOR) return ScoringDefinition.CORRECT_PICK;
  if (contestType === ContestType.SQUARES) return ScoringDefinition.SQUARES_PERIOD_WIN;
  if (scoringFamily === ScoringFamily.STROKE_PLAY) return ScoringDefinition.STROKES_TO_PAR_TOTAL;
  if (scoringFamily === ScoringFamily.FINISH_POSITION) return ScoringDefinition.FINISH_POSITION_POINTS;
  return ScoringDefinition.KNOCKOUT_ROUND_POINTS;
}

describe('the contest scoring settings migration', () => {
  async function seededTemplates() {
    return getPrisma().contestConfigTemplate.findMany({
      // The seeded leagues' templates only (a seeded league alone has a display order): a template
      // another test file makes meanwhile on a league of its own is not reference data.
      where: { sportLeague: { displayOrder: { not: null } } },
      select: {
        templateKey: true,
        contestType: true,
        configJson: true,
        sportLeague: { select: { scoringFamily: true } },
        scoringConfiguration: {
          select: {
            scoringDefinition: true,
            strokesToPar: { select: { unplayedRoundToPar: true } },
            finishPoints: { select: { didNotFinishPoints: true, places: { select: { place: true, points: true }, orderBy: { place: 'asc' } } } },
            gamePoints: { select: { scoringDefinition: true, pointsPerWin: true, roundMultiplier: true, upsetBonusPerSeed: true } },
          },
        },
      },
    });
  }

  it('scores every seeded template by its contest type\'s or its league\'s scoring family\'s definition', async () => {
    const templates = await seededTemplates();

    const mismatched = templates.filter((template) =>
      template.scoringConfiguration.scoringDefinition !== expectedDefinition(template.contestType, template.sportLeague.scoringFamily));

    expect(templates.length).toBeGreaterThan(0);
    expect(mismatched.map((template) => template.templateKey)).toEqual([]);
  });

  it('gives each template exactly its definition\'s settings row, a pick\'em its correct-pick row (18b.2b), and none to a definition that takes no settings', async () => {
    const templates = await seededTemplates();

    const settingsRows = templates.map(({ templateKey, contestType, scoringConfiguration: scoring }) => ({
      templateKey,
      contestType,
      definition: scoring.scoringDefinition,
      rows: [
        scoring.strokesToPar !== null && ScoringDefinition.STROKES_TO_PAR_TOTAL,
        scoring.finishPoints !== null && ScoringDefinition.FINISH_POSITION_POINTS,
        scoring.gamePoints?.scoringDefinition ?? false,
      ].filter((row) => row !== false),
    }));
    const withSettings = new Set<string>([ScoringDefinition.STROKES_TO_PAR_TOTAL, ScoringDefinition.FINISH_POSITION_POINTS, ScoringDefinition.KNOCKOUT_ROUND_POINTS]);
    const takesSettings = (definition: string, contestType: string) => withSettings.has(definition) || contestType === ContestType.PICK_EM;

    expect(settingsRows.filter(({ definition, contestType, rows }) => JSON.stringify(rows) !== JSON.stringify(takesSettings(definition, contestType) ? [definition] : [])))
      .toEqual([]);
  });

  it('carries the place points across as places 1 to n, never increasing, and every knockout setup as points per win, a multiplier and an upset bonus in range', async () => {
    const templates = await seededTemplates();
    const finish = templates.flatMap((template) => template.scoringConfiguration.finishPoints ?? []);
    const knockout = templates.flatMap((template) => template.scoringConfiguration.gamePoints ?? []).filter((row) => row.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS);

    expect(finish.length).toBeGreaterThan(0);
    expect(finish.filter(({ places }) => places.some((row, index) => row.place !== index + 1 || (index > 0 && row.points > places[index - 1].points)))).toEqual([]);
    expect(knockout.length).toBeGreaterThan(0);
    expect(knockout.filter((row) => row.pointsPerWin < 1 || row.roundMultiplier < 1 || row.upsetBonusPerSeed < 0)).toEqual([]);
  });

  it('removes the scoring key from every template\'s rules, so a setup\'s scoring has one home', async () => {
    const templates = await seededTemplates();

    expect(templates.filter((template) => typeof template.configJson === 'object' && template.configJson !== null && 'scoring' in template.configJson)
      .map((template) => template.templateKey)).toEqual([]);
  });
});

import {
  contestPickBasis,
  GamePickBasis,
  EventGrouping,
  LeaguePhase,
  MatchEnding,
  MatchStatus,
  SlotKind,
  TemplateCoverageMode,
  ContestType,
  ScoringFamily,
  Sport,
  assertNever,
  canMatchEndTied,
  SeriesFormat,
  knockoutRoundPoints,
  ScoringDefinition,
  findThinPlayoffTier,
  getTieredRosterSize,
  placeByLayout,
  priceFieldInBands,
  tierCountOf,
  TierProfileType,
  templateCoverageProblem,
  type ContestRoundCoverage,
  type ContestScoring,
  type SportEventRoundMatchResults,
  isRosterContestType,
  playerPickContestTypes,
  contestCountsInCup,
  type ContestConfigTemplate,
} from '@poolmaster/shared/domain';
import {
  integrationAdapters,
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { contestTypeDefinitions, typeDefinitionOf } from '../../support/contest-type-definitions';
import { pricingProfileDefinitions } from '../../support/budget-pricing';

/** The contest types a roster contest is picked by, read from the one rule that says so. */
const ROSTER_CONTEST_TYPES = contestTypeDefinitions.allDefinitions().filter(isRosterContestType).map((definition) => definition.code);
/** The roster types that pick teams; a league's Clutch Cards pick players and are checked on their own. */
const TEAM_ROSTER_CONTEST_TYPES = ROSTER_CONTEST_TYPES.filter((contestType) => !typeDefinitionOf(contestType).picksPlayers);
import { enumLabel } from '@poolmaster/shared/display-strings';
import { ContestConfigTemplateDtoSchema } from '@poolmaster/shared/dto';
import { COMMITTED_SETS, readCommittedSet, setFoldersAt } from '@poolmaster/test-data-documents';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { scoreKnockoutField } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/score-team';
import { expectDefined } from '../../support/expect-defined';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { roundSlot } from '../../support/round-slots';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { copiedTemplateRulesConfigurationId, newTemplateRulesConfigurationId, testRules, type TemplateRules } from '../../support/rules-configuration';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

/** A seeded league's knockout slot definitions, in play order: each one's name (null for its kind's word), kind and pairing (#2006). */
/** A league's postseason knockout rounds: its conference tournaments (a POSTSEASON_CONFERENCE phase) are read elsewhere. */
async function knockoutDefinitions(sportLeagueName: string): Promise<Array<[string | null, string, string]>> {
  const definitions = await getPrisma().sportLeagueCompetitionSlot.findMany({
    where: { sportLeague: { name: sportLeagueName }, slotKind: { notIn: ['WEEK', 'TOURNAMENT', 'THIRD_PLACE'] }, competition: { leaguePhase: { not: 'POSTSEASON_CONFERENCE' } } },
    select: { name: true, slotKind: true, pairing: true },
    orderBy: { slotKind: 'asc' },
  });
  return definitions.map(({ name, slotKind, pairing }) => [name, slotKind, pairing]);
}

// The contest templates the migrations seed, read back from real Postgres. A template with a
// sport league is offered only for that league's events, so a template pointing at a league of
// another sport would be offered nowhere it can be used: checked for every sport, so a mis-seeded
// row of any future sport fails here. Auto racing's series and their points presets (#624, and
// Formula 1 in #625) are checked value by value, and every sport's presets, golf and horse racing
// included, against the rules contest creation holds them to. No mocks.

// Every sport can host a contest, so every sport is owed presets.
const SCORED_SPORTS = Object.values(Sport);

/** Each template's scoring (#2018), read once the suite starts: the seeded templates do not change. */
let templateScorings = new Map<string, ContestScoring>();

/** A seeded template's scoring definition and settings. */
/** Every seeded template's rules with its entries-per-team limit, as the template repository reads them (#2120). */
let templateRules = new Map<string, TemplateRules>();
function seededRulesOf(templateId: string): TemplateRules {
  return expectDefined(templateRules.get(templateId), `template ${templateId}'s rules`);
}

function scoringOf(templateId: string): ContestScoring {
  return expectDefined(templateScorings.get(templateId), `template ${templateId}'s scoring`);
}

/**
 * The knockout settings a seeded template's key names: Straight up scores every win 1, Escalating
 * doubles each round, and Full adds the seed difference to an upset.
 */
function knockoutPresetScoring(templateKey: string): ContestScoring {
  return {
    scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
    settings: {
      nonKnockoutPointsPerWin: null,
      pointsPerWin: 1,
      roundMultiplier: templateKey.endsWith('-straight-up') ? 1 : 2,
      upsetBonusPerSeed: templateKey.endsWith('-upset-bonus') ? 1 : 0,
    },
  };
}

/** What a win in each of a knockout's first `rounds` rounds scores under this scoring: round n scores pointsPerWin × roundMultiplier^(n−1). */
function roundPointsOf(scoring: ContestScoring, rounds: number): number[] {
  if (scoring.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) throw new Error(`${scoring.scoringDefinition} scores no round`);
  return Array.from({ length: rounds }, (_, index) => knockoutRoundPoints(scoring.settings, index + 1));
}

/** Finish-place points from a series' points table, winner first, 0 for not finishing. */
function finishPointsScoring(table: readonly number[]): ContestScoring {
  return {
    scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
    settings: { places: table.map((points, index) => ({ place: index + 1, points })), didNotFinishPoints: 0 },
  };
}

/** The definition a contest type scores by: participants for a roster or bracket, else its own. */
function scoringDefinitionsFor(contestType: ContestType): readonly ScoringDefinition[] {
  if (contestType === ContestType.PICK_EM || contestType === ContestType.SURVIVOR) return [ScoringDefinition.CORRECT_PICK];
  if (contestType === ContestType.SQUARES) return [ScoringDefinition.SQUARES_PERIOD_WIN];
  // A contest picking players scores them by their stats in every Game they play, and only it does:
  // a team's row has no Game scores, so a team contest scored this way would never score (#2030).
  if (typeDefinitionOf(contestType).picksPlayers) return [ScoringDefinition.COMPOSITE_TOTAL];
  return [ScoringDefinition.STROKES_TO_PAR_TOTAL, ScoringDefinition.FINISH_POSITION_POINTS, ScoringDefinition.KNOCKOUT_ROUND_POINTS];
}

/**
 * Every seeded template, switched off or in a switched-off league too, league by league in the
 * order the template reads list them: no production read asks for every template (#2984).
 */
async function everySeededTemplate(): Promise<ContestConfigTemplate[]> {
  const repo = integrationAdapters().contestSetups;
  const leagues = await getPrisma().sportLeague.findMany({ select: { id: true }, orderBy: [{ sport: { displayOrder: 'asc' } }, { name: 'asc' }] });
  return (await Promise.all(leagues.map((league) => repo.findSetupsOfSportLeague(league.id)))).flat();
}

beforeAll(async () => {
  await setupIntegrationTests();
  const seeded = await everySeededTemplate();
  templateScorings = new Map(seeded.map((template) => [template.id, template.scoring]));
  templateRules = new Map(seeded.map((template) => [template.id, { ...template.rules, maxEntriesPerSquad: template.maxEntriesPerSquad }]));
  // The cleanup every suite runs keeps a league that a template names, and its sport's row.
  await cleanupTestData();
});
afterAll(async () => {
  await teardownIntegrationTests();
});

const NASCAR_CUP_POINTS = [40, 35, ...Array.from({ length: 34 }, (_, index) => 34 - index), 1, 1, 1, 1];
const INDYCAR_POINTS = [
  50, 40, 35, 32, 30, 28, 26, 24, 22, 20,
  ...Array.from({ length: 14 }, (_, index) => 19 - index),
  ...Array.from({ length: 9 }, () => 5),
];
const FORMULA_1_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
const POINTS_BY_SERIES: Record<string, number[]> = {
  'NASCAR Cup Series': NASCAR_CUP_POINTS,
  IndyCar: INDYCAR_POINTS,
  'Formula 1': FORMULA_1_POINTS,
};

describe('Seeded contest templates and their sport leagues', () => {
  it('gives every sport league offering an active player-pick template a scoring, rating and player tier profile, and rates no players in a league offering none', async () => {
    // A league's later rounds' player tier sets are built only after its players are rated, so a
    // league without a rating profile could never open a Clutch Card past its first round.
    const leagues = await getPrisma().sportLeague.findMany({
      select: {
        name: true,
        platformScoringProfileId: true,
        platformRatingProfileId: true,
        playerPlatformTierProfileId: true,
        contestConfigTemplates: { where: { active: true, contestType: { in: playerPickContestTypes(contestTypeDefinitions.allDefinitions()) } }, select: { id: true } },
      },
      orderBy: { name: 'asc' },
    });
    const offering = leagues.filter((league) => league.contestConfigTemplates.length > 0);

    expect(offering.length).toBeGreaterThan(1);
    expect(offering.filter((league) => league.platformScoringProfileId === null || league.platformRatingProfileId === null || league.playerPlatformTierProfileId === null).map((league) => league.name)).toEqual([]);
    expect(leagues.filter((league) => league.contestConfigTemplates.length === 0 && league.platformRatingProfileId !== null).map((league) => league.name)).toEqual([]);
  });

  it('seeds auto racing\'s three series, each with a budget, a tiered and a random-draw template of its own, every one the default of its format', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.AUTO_RACING } } },
      include: { sportLeague: { include: { sport: true } } },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(templates.map((template) => [
      template.sportLeague.name,
      template.templateKey,
      template.contestType,
      template.isDefault,
      template.active,
    ])).toEqual([
      ['Formula 1', 'formula-1-budget-points', ContestType.BUDGET_PICK, true, true],
      ['Formula 1', 'formula-1-random-draw-points', ContestType.RANDOM_DRAW, true, true],
      ['Formula 1', 'formula-1-tiered-points', ContestType.TIERED, true, true],
      ['IndyCar', 'indycar-budget-points', ContestType.BUDGET_PICK, true, true],
      ['IndyCar', 'indycar-random-draw-points', ContestType.RANDOM_DRAW, true, true],
      ['IndyCar', 'indycar-tiered-points', ContestType.TIERED, true, true],
      ['NASCAR Cup Series', 'nascar-cup-budget-points', ContestType.BUDGET_PICK, true, true],
      ['NASCAR Cup Series', 'nascar-cup-random-draw-points', ContestType.RANDOM_DRAW, true, true],
      ['NASCAR Cup Series', 'nascar-cup-tiered-points', ContestType.TIERED, true, true],
    ]);
    expect(new Set(templates.map((template) => template.sportLeague.sport.sport))).toEqual(new Set([Sport.AUTO_RACING]));
  });

  it('sorts the Formula 1 budget default first among the Formula 1 templates', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.AUTO_RACING }, name: 'Formula 1' } },
      orderBy: { sortOrder: 'asc' },
    });

    expect(templates.map((template) => template.templateKey)).toEqual([
      'formula-1-budget-points',
      'formula-1-tiered-points',
      'formula-1-random-draw-points',
    ]);
  });

  it('presets NASCAR Cup Series points over 40 places, IndyCar points over 33 and Formula 1 points over 10, each a valid template configuration', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.AUTO_RACING } } },
      include: { sportLeague: true },
    });

    expect(NASCAR_CUP_POINTS).toHaveLength(40);
    expect(INDYCAR_POINTS).toHaveLength(33);
    expect(FORMULA_1_POINTS).toHaveLength(10);
    expect(new Set(templates.map((template) => template.sportLeague.name)))
      .toEqual(new Set(Object.keys(POINTS_BY_SERIES)));
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(rules.contestType).toBe(template.contestType);
      expect(rules.maxEntriesPerSquad).toBe(1);
      expect(scoringOf(template.id)).toEqual(finishPointsScoring(POINTS_BY_SERIES[template.sportLeague.name]));
    }
  });

  it('counts five drivers in every series\' budget and tiered presets, so each tiered preset matches its budget twin, and one in the random draw', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.AUTO_RACING } } },
      orderBy: { templateKey: 'asc' },
    });

    const shapes = templates.map((template) => {
      const rules = seededRulesOf(template.id);
      switch (rules.contestType) {
        case ContestType.TIERED:
        case ContestType.CLUTCH_CARD:
          return [template.templateKey, rules.picksPerTier, rules.countedScores];
        case ContestType.BUDGET_PICK:
          return [template.templateKey, rules.rosterSize, rules.countedScores];
        case ContestType.RANDOM_DRAW:
          return [template.templateKey, rules.picksPerEntry, rules.countedScores];
        case ContestType.PICK_EM:
          // A pick'em preset picks games, not a lineup, so it counts no scores.
          return [template.templateKey, rules.mode];
        case ContestType.BRACKET:
          // A bracket preset picks every game to the final: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SURVIVOR:
          // A survivor preset picks one team a week: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SQUARES:
          // A squares preset claims boxes of a grid: no lineup, no counted scores.
          return [template.templateKey, rules.maxSquaresPerEntry];
        default:
          return assertNever(rules, 'contest type');
      }
    });

    expect(shapes).toEqual([
      ['formula-1-budget-points', 5, 5],
      ['formula-1-random-draw-points', 1, 1],
      ['formula-1-tiered-points', 1, 5],
      ['indycar-budget-points', 5, 5],
      ['indycar-random-draw-points', 1, 1],
      ['indycar-tiered-points', 1, 5],
      ['nascar-cup-budget-points', 5, 5],
      ['nascar-cup-random-draw-points', 1, 1],
      ['nascar-cup-tiered-points', 1, 5],
    ]);
  });
});

// No multi-tournament field pools (#2010, domain-model-concepts §4 *Not in the model*): the majors and Grand Slam pools are deleted;
// a league runs one contest per major and the Majors or Grand Slam Cup adds them up.
describe('Seeded multi-tournament pools', () => {
  it('seeds no majors pool on the PGA TOUR or the LPGA Tour and no Grand Slams pool on the ATP or the WTA', async () => {
    await expect(getPrisma().contestConfigTemplate.count({
      where: { templateKey: { in: ['pga-tour-majors-tiered', 'lpga-tour-majors-tiered', 'atp-slams-tiered-doubling', 'wta-slams-tiered-doubling'] } },
    })).resolves.toBe(0);
  });
});

// Cycling's tours and their Top 10 presets (#626), checked value by value.
const CYCLING_TOP_10_POINTS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

describe('Golf and horse racing setups, one copy per sport league', () => {
  it('gives PGA TOUR and LPGA Tour each their own copy of golf\'s six every-event setups, with the same keys and rules and three defaults each, so a change to one league\'s setup leaves the other\'s alone', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.GOLF } }, active: true },
      include: { sportLeague: true },
      orderBy: [{ sortOrder: 'asc' }],
    });
    const byLeague = (name: string) => templates.filter((template) => template.sportLeague.name === name);
    const shape = (template: (typeof templates)[number]) => [template.templateKey, template.isDefault, seededRulesOf(template.id)];

    expect(byLeague('PGA TOUR').map((template) => template.templateKey)).toEqual([
      'golf-tiered-pick-6',
      'golf-tiered-pick-6-all-count',
      'golf-budget-pick-6-best-4',
      'golf-budget-pick-6-all-count',
      'golf-random-draw-1',
      'golf-random-draw-3-best-2',
    ]);
    expect(byLeague('LPGA Tour').map(shape)).toEqual(byLeague('PGA TOUR').map(shape));
    expect(byLeague('PGA TOUR').filter((template) => template.isDefault)).toHaveLength(3);
    expect(new Set(templates.map((template) => template.id)).size).toBe(12);
  });

  it('pairs each tour\'s tiered and budget setups, 6 golfers with all counting and with the best 4 counting, the best-4 pair the default, and no setup picking from only some tiers', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.GOLF } }, contestType: { in: [ContestType.TIERED, ContestType.BUDGET_PICK] } },
      include: { sportLeague: true },
      orderBy: [{ sportLeague: { name: 'asc' } }, { sortOrder: 'asc' }],
    });

    const shapes = templates.map((template) => {
      const rules = seededRulesOf(template.id);
      if (rules.contestType === ContestType.TIERED) return [template.sportLeague.name, template.templateKey, template.isDefault, rules.picksPerTier, rules.countedScores];
      if (rules.contestType === ContestType.BUDGET_PICK) return [template.sportLeague.name, template.templateKey, template.isDefault, rules.rosterSize, rules.countedScores];
      throw new Error(`${template.templateKey} is not a roster template`);
    });
    const perTour = (name: string) => [
      [name, 'golf-tiered-pick-6', true, 1, 4],
      [name, 'golf-tiered-pick-6-all-count', false, 1, 6],
      [name, 'golf-budget-pick-6-best-4', true, 6, 4],
      [name, 'golf-budget-pick-6-all-count', false, 6, 6],
    ];
    expect(shapes).toEqual([...perTour('LPGA Tour'), ...perTour('PGA TOUR')]);
  });

  it('presets +8 for an unplayed round on every golf setup, each a valid template configuration, so a golf contest scores a missed round against its own setting', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { scoringFamily: ScoringFamily.STROKE_PLAY } },
    });

    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      expect(scoringOf(template.id)).toEqual({ scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } });
    }
  });

  it('gives US Thoroughbred horse racing\'s three setups as its own, kept while the league is switched off, one default per way of picking', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.HORSE_RACING } } },
      include: { sportLeague: true },
      orderBy: [{ sortOrder: 'asc' }],
    });

    expect(templates.map((template) => [template.sportLeague.name, template.templateKey, template.isDefault])).toEqual([
      ['US Thoroughbred', 'horse-racing-tiered-win-place-show', true],
      ['US Thoroughbred', 'horse-racing-budget-win-place-show', true],
      ['US Thoroughbred', 'horse-racing-random-draw-win-place-show', true],
    ]);
  });
});

describe('Seeded cycling tours and their Top 10 templates', () => {
  it('seeds cycling\'s two tours, each with a tiered, a budget and a random-draw template of its own, every one the default of its format', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.CYCLING } } },
      include: { sportLeague: { include: { sport: true } } },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(templates.map((template) => [
      template.sportLeague.name,
      template.templateKey,
      template.contestType,
      template.isDefault,
      template.active,
    ])).toEqual([
      ["UCI Women's WorldTour", 'uci-womens-worldtour-budget-top-10', ContestType.BUDGET_PICK, true, true],
      ["UCI Women's WorldTour", 'uci-womens-worldtour-random-draw-top-10', ContestType.RANDOM_DRAW, true, true],
      ["UCI Women's WorldTour", 'uci-womens-worldtour-tiered-top-10', ContestType.TIERED, true, true],
      ['UCI WorldTour', 'uci-worldtour-budget-top-10', ContestType.BUDGET_PICK, true, true],
      ['UCI WorldTour', 'uci-worldtour-random-draw-top-10', ContestType.RANDOM_DRAW, true, true],
      ['UCI WorldTour', 'uci-worldtour-tiered-top-10', ContestType.TIERED, true, true],
    ]);
    expect(new Set(templates.map((template) => template.sportLeague.sport.sport))).toEqual(new Set([Sport.CYCLING]));
  });

  it('presets Top 10 points (10 down to 1, 0 for an abandon) on every cycling template, each a valid template configuration', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ where: { sportLeague: { sport: { sport: Sport.CYCLING } } } });

    expect(templates).toHaveLength(6);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(rules.contestType).toBe(template.contestType);
      expect(rules.maxEntriesPerSquad).toBe(1);
      expect(scoringOf(template.id)).toEqual(finishPointsScoring(CYCLING_TOP_10_POINTS));
    }
  });

  it('counts five riders in the tiered and budget presets and one in the random draw', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.CYCLING } } },
      orderBy: { templateKey: 'asc' },
    });

    const shapes = templates.map((template) => {
      const rules = seededRulesOf(template.id);
      switch (rules.contestType) {
        case ContestType.TIERED:
        case ContestType.CLUTCH_CARD:
          return [template.templateKey, rules.picksPerTier, rules.countedScores];
        case ContestType.BUDGET_PICK:
          return [template.templateKey, rules.rosterSize, rules.countedScores];
        case ContestType.RANDOM_DRAW:
          return [template.templateKey, rules.picksPerEntry, rules.countedScores];
        case ContestType.PICK_EM:
          // A pick'em preset picks games, not a lineup, so it counts no scores.
          return [template.templateKey, rules.mode];
        case ContestType.BRACKET:
          // A bracket preset picks every game to the final: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SURVIVOR:
          // A survivor preset picks one team a week: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SQUARES:
          // A squares preset claims boxes of a grid: no lineup, no counted scores.
          return [template.templateKey, rules.maxSquaresPerEntry];
        default:
          return assertNever(rules, 'contest type');
      }
    });

    expect(shapes).toEqual([
      ['uci-womens-worldtour-budget-top-10', 5, 5],
      ['uci-womens-worldtour-random-draw-top-10', 1, 1],
      ['uci-womens-worldtour-tiered-top-10', 1, 5],
      ['uci-worldtour-budget-top-10', 5, 5],
      ['uci-worldtour-random-draw-top-10', 1, 1],
      ['uci-worldtour-tiered-top-10', 1, 5],
    ]);
  });
});

// Running's series and their Top 10 presets (#627), checked value by value.
const RUNNING_TOP_10_POINTS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

describe('Seeded running series and their Top 10 templates', () => {
  it('seeds running\'s two World Marathon Majors series, each with a tiered, a budget and a random-draw template of its own, every one the default of its format', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.RUNNING } } },
      include: { sportLeague: { include: { sport: true } } },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(templates.map((template) => [
      template.sportLeague.name,
      template.templateKey,
      template.contestType,
      template.isDefault,
      template.active,
      template.name,
    ])).toEqual([
      ['World Marathon Majors (men)', 'wmm-men-budget-top-10', ContestType.BUDGET_PICK, true, true, 'Budget: 4 runners under the cap, Top 10 points'],
      ['World Marathon Majors (men)', 'wmm-men-random-draw-top-10', ContestType.RANDOM_DRAW, true, true, 'Sweepstakes: 1 runner each, Top 10 points'],
      ['World Marathon Majors (men)', 'wmm-men-tiered-top-10', ContestType.TIERED, true, true, 'Tiered: 1 runner per tier, Top 10 points'],
      ['World Marathon Majors (women)', 'wmm-women-budget-top-10', ContestType.BUDGET_PICK, true, true, 'Budget: 4 runners under the cap, Top 10 points'],
      ['World Marathon Majors (women)', 'wmm-women-random-draw-top-10', ContestType.RANDOM_DRAW, true, true, 'Sweepstakes: 1 runner each, Top 10 points'],
      ['World Marathon Majors (women)', 'wmm-women-tiered-top-10', ContestType.TIERED, true, true, 'Tiered: 1 runner per tier, Top 10 points'],
    ]);
    expect(new Set(templates.map((template) => template.sportLeague.sport.sport))).toEqual(new Set([Sport.RUNNING]));
  });

  it('presets Top 10 points (10 down to 1, 0 for a runner who drops out) on every running template, each a valid template configuration', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ where: { sportLeague: { sport: { sport: Sport.RUNNING } } } });

    expect(templates).toHaveLength(6);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(rules.contestType).toBe(template.contestType);
      expect(rules.maxEntriesPerSquad).toBe(1);
      expect(scoringOf(template.id)).toEqual(finishPointsScoring(RUNNING_TOP_10_POINTS));
    }
  });

  it('counts four runners in the tiered (one from each of four tiers) and budget presets and one in the random draw', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.RUNNING } } },
      orderBy: { templateKey: 'asc' },
    });

    const shapes = templates.map((template) => {
      const rules = seededRulesOf(template.id);
      switch (rules.contestType) {
        case ContestType.TIERED:
        case ContestType.CLUTCH_CARD:
          return [template.templateKey, rules.picksPerTier, rules.countedScores];
        case ContestType.BUDGET_PICK:
          return [template.templateKey, rules.rosterSize, rules.countedScores];
        case ContestType.RANDOM_DRAW:
          return [template.templateKey, rules.picksPerEntry, rules.countedScores];
        case ContestType.PICK_EM:
          // A pick'em preset picks games, not a lineup, so it counts no scores.
          return [template.templateKey, rules.mode];
        case ContestType.BRACKET:
          // A bracket preset picks every game to the final: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SURVIVOR:
          // A survivor preset picks one team a week: no lineup, no counted scores.
          return [template.templateKey, rules.contestType];
        case ContestType.SQUARES:
          // A squares preset claims boxes of a grid: no lineup, no counted scores.
          return [template.templateKey, rules.maxSquaresPerEntry];
        default:
          return assertNever(rules, 'contest type');
      }
    });

    expect(shapes).toEqual([
      ['wmm-men-budget-top-10', 4, 4],
      ['wmm-men-random-draw-top-10', 1, 1],
      ['wmm-men-tiered-top-10', 1, 4],
      ['wmm-women-budget-top-10', 4, 4],
      ['wmm-women-random-draw-top-10', 1, 1],
      ['wmm-women-tiered-top-10', 1, 4],
    ]);
  });
});

// The NCAA tournaments' knockout presets (#699): what a win in each round scores when doubling.
const DOUBLING_ROUND_VALUES = [1, 2, 4, 8, 16, 32];

describe('Seeded NCAA basketball leagues and their knockout templates', () => {
  it('seeds both NCAA Division I leagues with one pick-4 tiered and one pick-4 budget template and three random draws, Straight up, Escalating and Full, the Full one the default (#2164)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.BASKETBALL } }, templateKey: { startsWith: 'ncaa-' }, contestType: { in: ROSTER_CONTEST_TYPES } },
      include: { sportLeague: { include: { sport: true } } },
      orderBy: [{ templateKey: 'asc' }],
    });

    const perLeague = (name: string, prefix: string) => [
      [name, `${prefix}-budget-pick-4`, ContestType.BUDGET_PICK, true, true],
      [name, `${prefix}-random-draw-doubling`, ContestType.RANDOM_DRAW, false, true],
      [name, `${prefix}-random-draw-doubling-upset-bonus`, ContestType.RANDOM_DRAW, true, true],
      [name, `${prefix}-random-draw-straight-up`, ContestType.RANDOM_DRAW, false, true],
      [name, `${prefix}-tiered-pick-4`, ContestType.TIERED, true, true],
    ];
    expect(templates.map((template) => [
      template.sportLeague.name,
      template.templateKey,
      template.contestType,
      template.isDefault,
      template.active,
    ])).toEqual([...perLeague('NCAA Men\'s Basketball', 'ncaa-men'), ...perLeague('NCAA Women\'s Basketball', 'ncaa-women')]);
    expect(new Set(templates.map((template) => template.sportLeague.sport.sport))).toEqual(new Set([Sport.BASKETBALL]));
  });

  it('presets round values 1, 2, 4, 8, 16 and 32 on every roster and bracket template but Straight up\'s 1 a round, with no upset bonus but on Full\'s seed difference times 1', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.BASKETBALL } }, templateKey: { startsWith: 'ncaa-' }, contestType: { notIn: [ContestType.SURVIVOR, ContestType.SQUARES] } },
    });

    expect(templates).toHaveLength(16);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(rules.contestType).toBe(template.contestType);
      expect(rules.maxEntriesPerSquad).toBe(1);
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
      if (!template.templateKey.endsWith('-straight-up')) expect(roundPointsOf(scoringOf(template.id), DOUBLING_ROUND_VALUES.length)).toEqual(DOUBLING_ROUND_VALUES);
    }
  });

  it('covers only the national championship game with each March Madness squares template, its tournament-wide squares deferred', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.BASKETBALL } }, contestType: ContestType.SQUARES },
      include: { slots: { include: { definition: { select: { slotKind: true } } } } },
      orderBy: { templateKey: 'asc' },
    });

    expect(templates.map((template) => [template.templateKey, template.slots.map((slot) => slot.definition.slotKind)])).toEqual([
      ['ncaa-men-squares', [SlotKind.FINAL]],
      ['ncaa-women-squares', [SlotKind.FINAL]],
    ]);
  });
});

// Soccer's competitions (#787): each a fixed knockout bracket, its presets doubling up to its
// final. The Copa América starts at the quarter-finals; the Champions League at its knockout
// play-offs, naming its own rounds. MLS starts at its wild card round, the NWSL at its
// quarterfinals, and each NCAA tournament at its first round, all naming their own rounds.
// Each row: name, key prefix, round values, the tiered and budget pick count (null: none, a
// playoff of eight teams or fewer), whether the field has seeds, and whether the league keeps one
// template per format (NCAA soccer, low interest: Derek, 2026-11-26), and whether it plays a group
// stage before its knockout. Such a tournament has two pairs of random draws (#2971): one over
// the whole Season, group matchdays and knockout rounds, dealt from the Season's teams, its
// doubling template the league's default; and one over its knockout rounds only, drawn from the
// teams seated in them.
const SOCCER_COMPETITIONS = [
  ['FIFA World Cup', 'world-cup', [1, 2, 4, 8, 16], 4, false, false, true],
  ['FIFA Women\'s World Cup', 'womens-world-cup', [1, 2, 4, 8], 4, false, false, true],
  ['UEFA European Championship', 'euro', [1, 2, 4, 8], 4, false, false, true],
  ['Copa América', 'copa-america', [1, 2, 4], null, false, false, true],
  ['UEFA Champions League', 'champions-league', [1, 2, 4, 8, 16], 4, false, false, false],
  ['MLS', 'mls', [1, 2, 4, 8, 16], 3, true, false, false],
  ['NWSL', 'nwsl', [1, 2, 4], null, true, false, false],
  ['NCAA Men\'s Soccer', 'ncaa-men-soccer', [1, 2, 4, 8, 16, 32], null, true, true, false],
  ['NCAA Women\'s Soccer', 'ncaa-women-soccer', [1, 2, 4, 8, 16, 32], null, true, true, false],
] as const;

describe('Seeded soccer competitions and their knockout templates', () => {
  it('seeds the ten soccer competitions, read back through the sport league repository, the leagues that name their knockout rounds naming them on their slots', async () => {
    const soccer = await getPrisma().sport.findUniqueOrThrow({ where: { sport: Sport.SOCCER } });
    const leagues = await integrationAdapters(getAppPrisma()).sportLeagues.findAll({ sportId: soccer.id });
    // In the platform's sport league order: each league's own place among soccer's (#3222).
    expect(leagues.map((league) => league.name)).toEqual([
      'FIFA World Cup', 'Premier League', 'UEFA Champions League', 'MLS', 'FIFA Women\'s World Cup', 'NWSL',
      'UEFA European Championship', 'Copa América', 'NCAA Men\'s Soccer', 'NCAA Women\'s Soccer',
    ]);
    // A round is named by its slot (#2006): the leagues that name their knockout rounds do so on their slot definitions.
    await expect(knockoutDefinitions('MLS')).resolves.toEqual([
      ['Wild Card', 'PLAY_IN', 'FIXED'], ['Round One', 'ROUND_OF_16', 'FIXED'], ['Conference Semifinals', 'QUARTERFINAL', 'FIXED'],
      ['Conference Finals', 'SEMIFINAL', 'FIXED'], ['MLS Cup', 'FINAL', 'FIXED'],
    ]);
    await expect(knockoutDefinitions('NWSL')).resolves.toEqual([[null, 'QUARTERFINAL', 'FIXED'], [null, 'SEMIFINAL', 'FIXED'], ['NWSL Championship', 'FINAL', 'FIXED']]);
  });

  it('offers squares only on the slots the owner\'s decision lists: the NFL\'s playoffs, college football\'s playoff, bowls and title games, and the March Madness finals; never a series league, soccer, hockey or a regular-season game (#2476)', async () => {
    const open = await getPrisma().sportLeagueCompetitionSlot.findMany({
      where: { squaresEligible: true },
      select: { key: true, sportLeague: { select: { name: true } } },
      orderBy: [{ sportLeague: { name: 'asc' } }, { key: 'asc' }],
    });

    expect(open.map((slot) => [slot.sportLeague.name, slot.key])).toEqual([
      ['NCAA Men\'s Basketball', 'FINAL'],
      ['NCAA Men\'s Football', 'BOWLS'], ['NCAA Men\'s Football', 'CONFERENCE_CHAMPIONSHIPS'], ['NCAA Men\'s Football', 'FINAL'],
      ['NCAA Men\'s Football', 'QUARTERFINAL'], ['NCAA Men\'s Football', 'ROUND_OF_16'], ['NCAA Men\'s Football', 'SEMIFINAL'],
      ['NCAA Women\'s Basketball', 'FINAL'],
      ['NFL', 'FINAL'], ['NFL', 'QUARTERFINAL'], ['NFL', 'ROUND_OF_16'], ['NFL', 'SEMIFINAL'],
    ]);
  });

  it.each(SOCCER_COMPETITIONS)('gives %s its knockout templates (#2164): a tiered and budget pair on a playoff of more than eight teams, Straight up, Escalating and, with seeds, Full random draws and brackets, Full the default where seeded, and no squares, and where it plays a group stage a pair of whole-Season random draws ahead of them, doubling the default, and a whole-Season survivor and pick\'em straight up after them, neither a default (#2971)', async (name, prefix, roundValues, rosterPicks, seeded, oneEach, groupStage) => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.SOCCER }, name }, contestType: { notIn: playerPickContestTypes(contestTypeDefinitions.allDefinitions()) }, slots: { some: { definition: { slotKind: { not: SlotKind.WEEK } } } } },
      orderBy: [{ sortOrder: 'asc' }],
    });

    const { ALL_LISTED, FROM_SLOT, SEASON } = TemplateCoverageMode;
    const expected = oneEach
      ? [
        [`${prefix}-random-draw-doubling-upset-bonus`, ContestType.RANDOM_DRAW, ALL_LISTED, true],
        [`${prefix}-bracket-doubling`, ContestType.BRACKET, ALL_LISTED, true],
      ]
      : [
        // Where the knockout takes a tiered and budget pair and a group stage is played, a
        // full-tournament pair picked once before the first group match goes ahead of it, and is
        // the default (#3075): the knockout pair stays offered.
        ...(groupStage && rosterPicks !== null ? [
          [`${prefix}-full-tournament-tiered-pick-4`, ContestType.TIERED, SEASON, true],
          [`${prefix}-full-tournament-budget-pick-4`, ContestType.BUDGET_PICK, SEASON, true],
        ] : []),
        ...(rosterPicks === null ? [] : [
          [`${prefix}-tiered-pick-${rosterPicks}`, ContestType.TIERED, ALL_LISTED, !groupStage],
          [`${prefix}-budget-pick-${rosterPicks}`, ContestType.BUDGET_PICK, ALL_LISTED, !groupStage],
        ]),
        ...(groupStage ? [
          [`${prefix}-full-tournament-random-draw-straight-up`, ContestType.RANDOM_DRAW, SEASON, false],
          [`${prefix}-full-tournament-random-draw-doubling`, ContestType.RANDOM_DRAW, SEASON, true],
        ] : []),
        [`${prefix}-random-draw-straight-up`, ContestType.RANDOM_DRAW, ALL_LISTED, false],
        [`${prefix}-random-draw-doubling`, ContestType.RANDOM_DRAW, ALL_LISTED, !seeded && !groupStage],
        ...(seeded ? [[`${prefix}-random-draw-doubling-upset-bonus`, ContestType.RANDOM_DRAW, ALL_LISTED, true]] : []),
        [`${prefix}-bracket-straight-up`, ContestType.BRACKET, ALL_LISTED, false],
        [`${prefix}-bracket-doubling`, ContestType.BRACKET, ALL_LISTED, !seeded],
        ...(seeded ? [[`${prefix}-bracket-doubling-upset-bonus`, ContestType.BRACKET, ALL_LISTED, true]] : []),
        [`${prefix}-knockout-survivor`, ContestType.SURVIVOR, FROM_SLOT, true],
        ...(groupStage ? [
          [`${prefix}-full-tournament-survivor`, ContestType.SURVIVOR, SEASON, false],
          [`${prefix}-full-tournament-pick-em-straight-up`, ContestType.PICK_EM, SEASON, false],
        ] : []),
      ];
    expect(templates.map((template) => [template.templateKey, template.contestType, template.coverageMode, template.isDefault])).toEqual(expected);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      if (rules.contestType === ContestType.SURVIVOR) {
        // The whole-Season survivor plays by the knockout survivor's rules, over every slot.
        if (template.coverageMode === SEASON) expect(rules).toEqual(seededRulesOf(expectDefined(templates.find((each) => each.templateKey === `${prefix}-knockout-survivor`)).id));
        continue;
      }
      if (rules.contestType === ContestType.PICK_EM) {
        // The whole-Season pick'em plays by the matchday pick'em straight up's rules and scoring.
        const matchday = await getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { templateKey: `${prefix}-matchday-pick-em-straight-up` }, select: { id: true } });
        expect([rules, scoringOf(template.id)]).toEqual([seededRulesOf(matchday.id), scoringOf(matchday.id)]);
        continue;
      }
      if (template.coverageMode === SEASON) {
        // A group win scores 1; the knockout rounds then score 2, 4, 8... on the doubling template and 1 each on straight up.
        const doubling = !template.templateKey.endsWith('-straight-up');
        expect(scoringOf(template.id)).toEqual({
          scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
          settings: { nonKnockoutPointsPerWin: 1, pointsPerWin: doubling ? 2 : 1, roundMultiplier: doubling ? 2 : 1, upsetBonusPerSeed: 0 },
        });
        if (rules.contestType === ContestType.RANDOM_DRAW) expect(rules).toMatchObject({ picksPerEntry: 1, countedScores: 1 });
        // A full-tournament roster: four teams, all counting in each event (#3075).
        else if (rules.contestType === ContestType.TIERED) expect(rules).toMatchObject({ picksPerTier: 1, countedScores: 4 });
        else expect(rules).toMatchObject({ contestType: ContestType.BUDGET_PICK, rosterSize: 4, countedScores: 4 });
        continue;
      }
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
      if (!template.templateKey.endsWith('-straight-up')) expect(roundPointsOf(scoringOf(template.id), roundValues.length)).toEqual(roundValues);
      if (rules.contestType === ContestType.BUDGET_PICK) expect([rules.rosterSize, rules.countedScores]).toEqual([rosterPicks, rosterPicks]);
      if (rules.contestType === ContestType.TIERED) expect([rules.picksPerTier, rules.countedScores]).toEqual([1, rosterPicks]);
    }
  });
});

// League seasons and group matchdays (#787): a week of games is a week event, as an NFL week is.
describe('Seeded soccer week templates', () => {
  it('gives the Premier League pick\'em straight up and confidence, offering no draw pick, and Last Man Standing, whose teams can be picked again once all 20 are used', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.SOCCER }, name: 'Premier League' } },
      orderBy: [{ sortOrder: 'asc' }],
    });

    expect(templates.map((template) => [template.templateKey, template.contestType, template.coverageMode, template.isDefault, seededRulesOf(template.id)])).toEqual([
      ['premier-league-pick-em-straight-up', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, true, { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null, maxEntriesPerSquad: 1 }],
      ['premier-league-pick-em-confidence', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, false, { contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null, maxEntriesPerSquad: 1 }],
      ['premier-league-survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, true, { contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1 }],
    ]);
  });

  it('gives MLS the Premier League\'s three week templates on its 34 regular-season matchweeks and no playoff slot, ahead of its playoff templates, its playoff survivor staying the default survivor (#3857)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.SOCCER }, name: 'MLS' } },
      include: { slots: { select: { definition: { select: { slotKind: true, competition: { select: { code: true } } } } } } },
      orderBy: [{ sortOrder: 'asc' }],
    });
    const weekTemplates = templates.filter((template) => ['mls-pick-em-straight-up', 'mls-pick-em-confidence', 'mls-survivor'].includes(template.templateKey));

    expect(weekTemplates.map((template) => [template.templateKey, template.contestType, template.coverageMode, template.isDefault, template.sortOrder, seededRulesOf(template.id)])).toEqual([
      ['mls-pick-em-straight-up', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, true, 1, { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null, maxEntriesPerSquad: 1 }],
      ['mls-pick-em-confidence', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, false, 2, { contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null, maxEntriesPerSquad: 1 }],
      ['mls-survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, false, 3, { contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1 }],
    ]);
    for (const template of weekTemplates) {
      expect(template.slots).toHaveLength(34);
      expect(template.slots.every((slot) => slot.definition.slotKind === SlotKind.WEEK && slot.definition.competition.code === 'REGULAR')).toBe(true);
    }
    expect(templates.filter((template) => template.contestType === ContestType.SURVIVOR && template.isDefault).map((template) => template.templateKey)).toEqual(['mls-knockout-survivor']);
  });

  it('says in every survivor description that a missed pick puts the entry out, and a tie or a draw where a game it covers can end level and only there (#4623)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.SURVIVOR },
      select: { templateKey: true, description: true, slots: { select: { definition: { select: { canEndTied: true, seriesFormat: true } } } } },
    });

    expect(templates.length).toBeGreaterThan(20);
    expect(templates.filter(({ description }) => !description.includes('or a missed pick puts the entry out')).map(({ templateKey }) => templateKey)).toEqual([]);
    const wrong = templates.filter(({ description, slots }) => /\ba (?:tie|draw)\b/.test(description) !== slots.some(({ definition }) => canMatchEndTied(definition)));
    expect(wrong.map(({ templateKey }) => templateKey)).toEqual([]);
  });

  it('asks for every winner, never every game, in the description of a bracket that covers a match of more than one game (#4623)', async () => {
    const overSeries = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.BRACKET, slots: { some: { definition: { seriesFormat: { not: SeriesFormat.SINGLE_GAME } } } } },
      select: { templateKey: true, description: true },
    });

    expect(overSeries.length).toBeGreaterThan(10);
    expect(overSeries.filter(({ description }) => /every (?:game|match)\b/.test(description)).map(({ templateKey }) => templateKey)).toEqual([]);
  });

  it('offers a draw pick in no pick\'em description, every game pick naming a team (#2016)', async () => {
    const offeringDraws = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.PICK_EM, description: { contains: 'or a draw' } },
      select: { templateKey: true },
    });

    expect(offeringDraws).toEqual([]);
  });

  it.each(SOCCER_COMPETITIONS.filter(([name]) => ['FIFA World Cup', 'FIFA Women\'s World Cup', 'UEFA European Championship', 'Copa América', 'UEFA Champions League'].includes(name)))(
    'gives %s pick\'em for its group matchdays, straight up the default, each covering the matchdays of its one competition, and no matchday survivor',
    async (name, prefix) => {
      const templates = await getPrisma().contestConfigTemplate.findMany({
        where: { sportLeague: { sport: { sport: Sport.SOCCER }, name }, templateKey: { contains: 'matchday' } },
        include: { slots: true },
        orderBy: [{ sortOrder: 'asc' }],
      });

      // Each covers the league's WEEK slots, its matchdays (#2010, #2167): the Champions League's
      // eight league-phase weeks, and a tournament's three group matchdays, which make its group
      // stage, a competition of their own (#2971).
      const matchdays = await getPrisma().sportLeagueCompetitionSlot.findMany({
        where: { sportLeague: { sport: { sport: Sport.SOCCER }, name }, slotKind: SlotKind.WEEK },
        select: { id: true, competition: { select: { phase: { select: { phase: true } }, slots: { select: { slotKind: true } } } } },
      });
      expect(templates.map((template) => [template.templateKey, template.contestType, template.isDefault, template.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort()])).toEqual([
        [`${prefix}-matchday-pick-em-straight-up`, ContestType.PICK_EM, true, matchdays.map((matchday) => matchday.id).sort()],
        [`${prefix}-matchday-pick-em-confidence`, ContestType.PICK_EM, false, matchdays.map((matchday) => matchday.id).sort()],
      ]);
      expect(matchdays.length).toBe(name === 'UEFA Champions League' ? 8 : 3);
      // Matchdays are a regular phase of their own, apart from the knockout rounds: a tournament's
      // group stage (#2971), as the Champions League's league phase is.
      expect(matchdays.map((matchday) => [matchday.competition.phase.phase, matchday.competition.slots.every((slot) => slot.slotKind === SlotKind.WEEK)])).toEqual(matchdays.map(() => [LeaguePhase.REGULAR, true]));
    },
  );
});

// Tennis (#704): the ATP and the WTA, each a fixed knockout draw of seven rounds, their presets
// doubling to 64 in the final, each on one tournament at a time (#2010); and the NCAA singles
// championships, draws of six rounds doubling to 32.
const TENNIS_ROUND_VALUES = [1, 2, 4, 8, 16, 32, 64];

describe('Seeded tennis tours and their knockout templates', () => {
  it('seeds the ATP, the WTA and the NCAA singles championships on tennis\'s tiers, the NCAA\'s six rounds as knockout slots named by kind', async () => {
    const tennis = await getPrisma().sport.findUniqueOrThrow({ where: { sport: Sport.TENNIS } });
    const leagues = await integrationAdapters(getAppPrisma()).sportLeagues.findAll({ sportId: tennis.id });
    expect(new Set(leagues.map((league) => league.participantType))).toEqual(new Set(['INDIVIDUAL']));
    const platformTierProfileCodes = new Map((await getPrisma().platformTierProfile.findMany()).map((profile) => [profile.id, profile.code]));
    expect(leagues.map((league) => [league.name, platformTierProfileCodes.get(league.platformTierProfileId)])).toEqual([
      ['ATP', 'TIERS_6_OF_8'],
      ['WTA', 'TIERS_6_OF_8'],
      ['NCAA Men\'s Tennis', 'TIERS_6_OF_8'],
      ['NCAA Women\'s Tennis', 'TIERS_6_OF_8'],
    ]);
    // An NCAA championship's rounds are its six knockout slots, named by kind; a tour's Slam is one TOURNAMENT slot.
    await expect(knockoutDefinitions('NCAA Men\'s Tennis')).resolves.toEqual(
      ['ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'].map((slotKind) => [null, slotKind, 'FIXED']),
    );
  });

  it.each([
    ['ATP', 'atp', TemplateCoverageMode.ONE_SLOT, TENNIS_ROUND_VALUES],
    ['WTA', 'wta', TemplateCoverageMode.ONE_SLOT, TENNIS_ROUND_VALUES],
    ['NCAA Men\'s Tennis', 'ncaa-men-tennis', TemplateCoverageMode.ALL_LISTED, [1, 2, 4, 8, 16, 32]],
    ['NCAA Women\'s Tennis', 'ncaa-women-tennis', TemplateCoverageMode.ALL_LISTED, [1, 2, 4, 8, 16, 32]],
  ] as const)('gives %s ten knockout templates (#2164): tiered and budget twins over the whole field with all counting (the defaults) and the best four counting, all scored Full, three random draws and three brackets with Full the default, and no survivor', async (name, prefix, coverage, roundValues) => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.TENNIS }, name } },
      orderBy: [{ sortOrder: 'asc' }],
    });

    expect(templates.map((template) => [template.templateKey, template.contestType, template.coverageMode, template.isDefault])).toEqual([
      [`${prefix}-tiered-doubling-upset-bonus`, ContestType.TIERED, coverage, true],
      [`${prefix}-tiered-best-four-doubling-upset-bonus`, ContestType.TIERED, coverage, false],
      [`${prefix}-budget-doubling-upset-bonus`, ContestType.BUDGET_PICK, coverage, true],
      [`${prefix}-budget-best-four-doubling-upset-bonus`, ContestType.BUDGET_PICK, coverage, false],
      [`${prefix}-random-draw-straight-up`, ContestType.RANDOM_DRAW, coverage, false],
      [`${prefix}-random-draw-doubling`, ContestType.RANDOM_DRAW, coverage, false],
      [`${prefix}-random-draw-doubling-upset-bonus`, ContestType.RANDOM_DRAW, coverage, true],
      [`${prefix}-bracket-straight-up`, ContestType.BRACKET, coverage, false],
      [`${prefix}-bracket-doubling`, ContestType.BRACKET, coverage, false],
      [`${prefix}-bracket-doubling-upset-bonus`, ContestType.BRACKET, coverage, true],
    ]);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
      if (!template.templateKey.endsWith('-straight-up')) expect(roundPointsOf(scoringOf(template.id), roundValues.length)).toEqual(roundValues);
      const counted = template.templateKey.includes('best-four') ? 4 : 6;
      if (rules.contestType === ContestType.TIERED) expect([rules.picksPerTier, rules.countedScores]).toEqual([1, counted]);
      if (rules.contestType === ContestType.BUDGET_PICK) expect([rules.rosterSize, rules.countedScores]).toEqual([6, counted]);
    }
  });
});

// The NFL's knockout presets (#702): four playoff rounds, so the doubling stops at 8.
describe('The seeded NFL league and its knockout templates', () => {
  it('seeds the NFL, which reseeds, with Straight up, Escalating and Full random draws, Full the default (#2164), and one pick-3 tiered and one pick-3 budget template (#2160), all on round values 1, 2, 4, 8 but Straight up\'s 1 a round', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      // The team roster templates; the NFL's Clutch Cards pick players, below.
      where: { sportLeague: { sport: { sport: Sport.FOOTBALL } }, templateKey: { startsWith: 'nfl-' }, contestType: { in: TEAM_ROSTER_CONTEST_TYPES } },
      include: { sportLeague: true },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(new Set(templates.map((template) => template.sportLeague.name))).toEqual(new Set(['NFL']));
    // The NFL reseeds: every postseason slot it plays is RESEEDED (#2006).
    expect(new Set((await knockoutDefinitions('NFL')).map(([, , pairing]) => pairing))).toEqual(new Set(['RESEEDED']));
    expect(templates.map((template) => [template.templateKey, template.contestType, template.isDefault])).toEqual([
      ['nfl-budget-pick-3', ContestType.BUDGET_PICK, true],
      ['nfl-random-draw-doubling', ContestType.RANDOM_DRAW, false],
      ['nfl-random-draw-doubling-upset-bonus', ContestType.RANDOM_DRAW, true],
      ['nfl-random-draw-straight-up', ContestType.RANDOM_DRAW, false],
      ['nfl-tiered-pick-3', ContestType.TIERED, true],
    ]);
    for (const template of templates) {
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
    }
  });

  it('seeds the NFL\'s three Clutch Cards, the whole playoffs (its default), the conference finals and the Super Bowl, each 1 player per tier with the best 4 counting, scored by composite total, on a league that names the RATING player tier profile', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.CLUTCH_CARD, sportLeague: { urlSegment: 'nfl', sport: { sport: Sport.FOOTBALL } } },
      include: { slots: { select: { definition: { select: { key: true } } } }, sportLeague: { include: { playerPlatformTierProfile: true } } },
      orderBy: { sortOrder: 'asc' },
    });

    expect(templates.map((template) => [template.templateKey, template.isDefault, template.coverageMode, template.slots.map((slot) => slot.definition.key).sort()])).toEqual([
      ['nfl-clutch-card-playoffs', true, 'ALL_LISTED', ['FINAL', 'QUARTERFINAL', 'ROUND_OF_16', 'SEMIFINAL']],
      ['nfl-clutch-card-conference-finals', false, 'ONE_SLOT', ['SEMIFINAL']],
      ['nfl-clutch-card-super-bowl', false, 'ONE_SLOT', ['FINAL']],
    ]);
    for (const template of templates) {
      expect(seededRulesOf(template.id)).toEqual({ contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 });
      expect(scoringOf(template.id)).toEqual({ scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} });
      expect(template.sportLeague.playerPlatformTierProfile?.code).toBe('CLUTCH_CARD_STARS');
    }
  });

  // The Clutch Cup (26.3, #2030): only a single-round card counts, and a league gets the cup where its
  // counted cards can give two or more counted contests a year.
  it('counts every single-round Clutch Card template in cups and no Clutch Card over more than one round, the NFL\'s conference finals and Super Bowl cards counted and its playoffs card not', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.CLUTCH_CARD },
      select: { templateKey: true, coverageMode: true, countsInCups: true, sportLeague: { select: { urlSegment: true } } },
      orderBy: { templateKey: 'asc' },
    });

    expect(templates.filter((template) => template.countsInCups !== (template.coverageMode === 'ONE_SLOT')).map((template) => template.templateKey)).toEqual([]);
    expect(templates.filter((template) => template.sportLeague.urlSegment === 'nfl').map((template) => [template.templateKey, template.countsInCups])).toEqual([
      ['nfl-clutch-card-conference-finals', true],
      ['nfl-clutch-card-playoffs', false],
      ['nfl-clutch-card-super-bowl', true],
    ]);
  });

  it('seeds a Clutch Cup on exactly the sport leagues with two or more active counted Clutch Card templates, each every slot of the year and Clutch Cards only: every league with a semifinals or conference finals card and a final card', async () => {
    const prisma = getPrisma();
    const counted = await prisma.contestConfigTemplate.groupBy({ by: ['sportLeagueId'], where: { contestType: ContestType.CLUTCH_CARD, countsInCups: true, active: true }, _count: { _all: true } });
    const cups = await prisma.sportLeagueCupDefinition.findMany({
      where: { nameKind: 'CLUTCH' },
      select: { sportLeagueId: true, key: true, coverage: true, contestTypes: { select: { contestType: true } }, slots: { select: { id: true } }, sportLeague: { select: { urlSegment: true } } },
    });

    expect(cups.map((cup) => cup.sportLeagueId).sort()).toEqual(counted.filter((league) => league._count._all >= 2).map((league) => league.sportLeagueId).sort());
    expect(cups.filter((cup) => cup.key !== 'CLUTCH' || cup.coverage !== 'ALL_SLOTS' || cup.slots.length > 0 || JSON.stringify(cup.contestTypes) !== JSON.stringify([{ contestType: ContestType.CLUTCH_CARD }]))).toEqual([]);
    // Each league with a semifinals (or conference finals) card and a final card (#2030).
    expect(cups.map((cup) => cup.sportLeague.urlSegment).sort()).toEqual(['mlb', 'mls', 'nba', 'ncaamb', 'ncaamf', 'ncaawb', 'nfl', 'nhl', 'ucl', 'wnba', 'world-cup']);
  });

  it('counts a single-round Clutch Card in its league\'s Clutch Cup, and neither a Clutch Card over more than one round nor any other contest type of the league', async () => {
    const prisma = getPrisma();
    const cups = await prisma.sportLeagueCupDefinition.findMany({
      where: { nameKind: 'CLUTCH' },
      select: {
        coverage: true,
        contestTypes: { select: { contestType: true } },
        sportLeague: { select: { contestConfigTemplates: { select: { templateKey: true, contestType: true, coverageMode: true, countsInCups: true, slots: { select: { sportLeagueCompetitionSlotId: true } } } } } },
      },
    });

    expect(cups.length).toBeGreaterThan(0);
    for (const cup of cups) {
      const definition = { coverage: cup.coverage, contestTypes: cup.contestTypes.map((row) => row.contestType), slotDefinitionIds: [] };
      const counts = cup.sportLeague.contestConfigTemplates
        .filter((template) => contestCountsInCup({ contestType: template.contestType, countsInCups: template.countsInCups, slotDefinitionIds: template.slots.map((slot) => slot.sportLeagueCompetitionSlotId) }, definition))
        .map((template) => template.templateKey);
      const singleRoundCards = cup.sportLeague.contestConfigTemplates
        .filter((template) => template.contestType === ContestType.CLUTCH_CARD && template.coverageMode === 'ONE_SLOT')
        .map((template) => template.templateKey);
      expect(counts.sort()).toEqual(singleRoundCards.sort());
    }
  });

  // Squares (#711, #786, #2164): only on football and March Madness, each its league's default squares preset.
  it('seeds one squares template on the NFL and men\'s and women\'s March Madness and one on each of NCAA men\'s football\'s CFP, bowls and conference title games, the CFP\'s its default, and none on any hockey or soccer league, ten boxes per entry and one entry per squad', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.SQUARES },
      include: { sportLeague: { include: { sport: true } } },
      orderBy: { templateKey: 'asc' },
    });

    expect(templates.map((template) => [template.templateKey, template.sportLeague.sport.sport, template.contestType, template.isDefault, template.sportLeague.name])).toEqual([
      ['bowls-squares', Sport.FOOTBALL, ContestType.SQUARES, false, 'NCAA Men\'s Football'],
      ['cfp-squares', Sport.FOOTBALL, ContestType.SQUARES, true, 'NCAA Men\'s Football'],
      ['conference-championships-squares', Sport.FOOTBALL, ContestType.SQUARES, false, 'NCAA Men\'s Football'],
      ['ncaa-men-squares', Sport.BASKETBALL, ContestType.SQUARES, true, 'NCAA Men\'s Basketball'],
      ['ncaa-women-squares', Sport.BASKETBALL, ContestType.SQUARES, true, 'NCAA Women\'s Basketball'],
      ['nfl-squares', Sport.FOOTBALL, ContestType.SQUARES, true, 'NFL'],
    ]);
    for (const template of templates) {
      expect(seededRulesOf(template.id))
        .toEqual({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, maxEntriesPerSquad: 1 });
    }
  });

  it('gives each seeded league\'s slot definitions their period unit and count, one family each: quarters, halves, periods, innings, holes, and none for a race (#786, #2047)', async () => {
    const slots = await getPrisma().sportLeagueCompetitionSlot.findMany({
      where: { sportLeague: { name: { in: ['NFL', 'NBA', 'NCAA Men\'s Basketball', 'NHL', 'MLB', 'PGA TOUR', 'Formula 1'] } } },
      select: { periodUnit: true, periodCount: true, sportLeague: { select: { name: true } } },
    });
    const periodsByLeague = new Map<string, Set<string>>();
    for (const slot of slots) {
      const periods = slot.periodUnit === null ? 'none' : `${slot.periodUnit} x ${String(slot.periodCount)}`;
      periodsByLeague.set(slot.sportLeague.name, new Set([...(periodsByLeague.get(slot.sportLeague.name) ?? []), periods]));
    }
    expect(Object.fromEntries([...periodsByLeague].map(([league, periods]) => [league, [...periods]]))).toEqual({
      'NFL': ['QUARTER x 4'],
      'NBA': ['QUARTER x 4'],
      'NCAA Men\'s Basketball': ['HALF x 2'],
      'NHL': ['PERIOD x 3'],
      'MLB': ['INNING x 9'],
      'PGA TOUR': ['HOLE x 18'],
      'Formula 1': ['none'],
    });
  });

  it('calls the NCAA Division I tennis championships leagues and leaves every other seeded sport league on its sport\'s noun (#834)', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      where: { noun: { not: null } },
      select: { name: true, noun: true, sport: { select: { sport: true } } },
      orderBy: { name: 'asc' },
    });
    expect(leagues).toEqual([
      { name: 'NCAA Men\'s Tennis', noun: 'LEAGUE', sport: { sport: 'TENNIS' } },
      { name: 'NCAA Women\'s Tennis', noun: 'LEAGUE', sport: { sport: 'TENNIS' } },
    ]);
  });

  it('gives every seeded sport league its own place among its sport\'s leagues, the major professional leagues before the NCAA\'s', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      select: { name: true, displayOrder: true, sport: { select: { sport: true } } },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
    expect(leagues.filter((league) => league.displayOrder === null).map((league) => league.name)).toEqual([]);
    const namesBySport = new Map<string, string[]>();
    for (const league of leagues) {
      namesBySport.set(league.sport.sport, [...(namesBySport.get(league.sport.sport) ?? []), league.name]);
    }
    for (const sport of namesBySport.keys()) {
      const orders = leagues.filter((league) => league.sport.sport === sport).map((league) => league.displayOrder);
      expect(new Set(orders).size).toBe(orders.length);
    }
    expect(namesBySport.get(Sport.FOOTBALL)).toEqual(['NFL', 'NCAA Men\'s Football']);
    expect(namesBySport.get(Sport.BASKETBALL)).toEqual(['NBA', 'WNBA', 'NCAA Men\'s Basketball', 'NCAA Women\'s Basketball']);
    expect(namesBySport.get(Sport.BASEBALL)).toEqual(['MLB']);
    expect(namesBySport.get(Sport.GOLF)).toEqual(['PGA TOUR', 'LPGA Tour']);
    // #1716: horse racing's one league is reference data, as every other sport's leagues are.
    expect(namesBySport.get(Sport.HORSE_RACING)).toEqual(['US Thoroughbred']);
    expect(namesBySport.get(Sport.HOCKEY)).toEqual(['NHL', 'PWHL', 'NCAA Men\'s Hockey', 'NCAA Women\'s Hockey']);
    expect(namesBySport.get(Sport.SOCCER)?.slice(-2)).toEqual(['NCAA Men\'s Soccer', 'NCAA Women\'s Soccer']);
  });

  it('gives every seeded active event page with offers exactly one primary offer, whose edition dates the page', async () => {
    const pages = await getPrisma().eventPage.findMany({ where: { isActive: true }, select: { urlSegment: true, offers: { select: { isPrimary: true } } } });

    expect(pages.filter((page) => page.offers.length > 0 && page.offers.filter((offer) => offer.isPrimary).length !== 1).map((page) => page.urlSegment)).toEqual([]);
  });
});

// What contest creation holds a template's rules to, checked on every seeded template of every
// sport rather than sport by sport, so a preset seeded for a new sport or series that no
// commissioner could create a contest from fails here instead of on the create page.
/**
 * The other leagues' Clutch Cards (26.2d, #2030), by playoff shape (docs/CONTEST-TEMPLATE-GUIDELINES.md):
 * a single-game knockout gets the whole playoff (its default), the semifinals and the final; a series
 * knockout, read from its final's BEST_OF series format, the series before the final (its default)
 * and the final; a single-match tournament (a soccer cup) the semifinals (its default) and the final.
 */
const CLUTCH_CARD_SHAPES: readonly { sport: Sport; league: string; cards: readonly (readonly [string, boolean, TemplateCoverageMode, readonly string[]])[] }[] = [
  { sport: Sport.FOOTBALL, league: 'ncaamf', cards: [
    ['ncaamf-clutch-card-playoff', true, TemplateCoverageMode.ALL_LISTED, ['FINAL', 'QUARTERFINAL', 'ROUND_OF_16', 'SEMIFINAL']],
    ['ncaamf-clutch-card-semifinals', false, TemplateCoverageMode.ONE_SLOT, ['SEMIFINAL']],
    ['ncaamf-clutch-card-championship', false, TemplateCoverageMode.ONE_SLOT, ['FINAL']],
  ] },
  ...(['ncaamb', 'ncaawb'] as const).map((league) => ({ sport: Sport.BASKETBALL, league, cards: [
    [`${league}-clutch-card-tournament`, true, TemplateCoverageMode.ALL_LISTED, ['FINAL', 'QUARTERFINAL', 'ROUND_OF_16', 'ROUND_OF_32', 'ROUND_OF_64', 'SEMIFINAL']],
    [`${league}-clutch-card-semifinals`, false, TemplateCoverageMode.ONE_SLOT, ['SEMIFINAL']],
    [`${league}-clutch-card-championship`, false, TemplateCoverageMode.ONE_SLOT, ['FINAL']],
  ] as const })),
  ...([
    [Sport.BASKETBALL, 'nba', 'conference-finals', 'finals'],
    [Sport.BASKETBALL, 'wnba', 'semifinals', 'finals'],
    [Sport.HOCKEY, 'nhl', 'conference-finals', 'stanley-cup-final'],
    [Sport.BASEBALL, 'mlb', 'lcs', 'world-series'],
    [Sport.SOCCER, 'world-cup', 'semifinals', 'final'],
    [Sport.SOCCER, 'ucl', 'semifinals', 'final'],
    [Sport.SOCCER, 'mls', 'conference-finals', 'mls-cup'],
  ] as const).map(([sport, league, semifinal, final]) => ({ sport, league, cards: [
    [`${league}-clutch-card-${semifinal}`, true, TemplateCoverageMode.ONE_SLOT, ['SEMIFINAL']],
    [`${league}-clutch-card-${final}`, false, TemplateCoverageMode.ONE_SLOT, ['FINAL']],
  ] as const })),
];

describe('The other leagues\' Clutch Cards (26.2d)', () => {
  for (const { sport, league, cards } of CLUTCH_CARD_SHAPES) {
    it(`seeds ${league}'s Clutch Cards for its playoff shape, its widest the default, each 1 player per tier with the best 4 counting, scored by composite total, on a league that names the Clutch Card player tier profile`, async () => {
      const templates = await getPrisma().contestConfigTemplate.findMany({
        where: { contestType: ContestType.CLUTCH_CARD, sportLeague: { urlSegment: league, sport: { sport } } },
        include: { slots: { select: { definition: { select: { key: true, seriesFormat: true } } } }, sportLeague: { include: { playerPlatformTierProfile: true } } },
        orderBy: { sortOrder: 'asc' },
      });

      expect(templates.map((template) => [template.templateKey, template.isDefault, template.coverageMode, template.slots.map((slot) => slot.definition.key).sort()])).toEqual(cards);
      for (const template of templates) {
        expect(seededRulesOf(template.id)).toEqual({ contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 });
        expect(scoringOf(template.id)).toEqual({ scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} });
        expect(template.sportLeague.playerPlatformTierProfile?.code).toBe('CLUTCH_CARD_STARS');
      }
    });
  }

  it('gives a series knockout, read from its final\'s BEST_OF series format, single-series cards only, and a single-game playoff a card on its final', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: ContestType.CLUTCH_CARD },
      include: { slots: { select: { definition: { select: { key: true, seriesFormat: true } } } } },
    });

    for (const template of templates) {
      const formats = new Set(template.slots.map((slot) => slot.definition.seriesFormat));
      if (formats.has('BEST_OF')) expect(template.coverageMode).toBe(TemplateCoverageMode.ONE_SLOT);
    }
    const leaguesWithACard = new Set(templates.map((template) => template.sportLeagueId));
    for (const sportLeagueId of leaguesWithACard) {
      const finals = templates.filter((template) => template.sportLeagueId === sportLeagueId && template.coverageMode === TemplateCoverageMode.ONE_SLOT
        && template.slots.length === 1 && template.slots[0]?.definition.key === 'FINAL');
      expect(finals).toHaveLength(1);
    }
  });
});

describe('Every seeded contest template, whatever its sport', () => {
  async function activeTemplates() {
    return getPrisma().contestConfigTemplate.findMany({
      where: { active: true },
      include: {
        sportLeague: { include: { platformTierProfile: { include: { _count: { select: { ranges: true } } } }, playerPlatformTierProfile: true, sport: true } },
        slots: { select: { sportLeagueCompetitionSlotId: true } },
      },
      orderBy: [{ sportLeague: { sport: { sport: 'asc' } } }, { templateKey: 'asc' }],
    });
  }

  it('parses as its own contest type\'s rules, scored by a definition the sport offers or one that needs no settings, COMPOSITE_TOTAL for every player-pick template and for no other', async () => {
    const templates = await activeTemplates();

    expect(new Set(templates.map((template) => template.sportLeague.sport.sport))).toEqual(new Set(SCORED_SPORTS));
    const problems = templates.flatMap((template) => {
      // Its rules and its scoring answer as one value typed by its contest type (#3379): a stored
      // pairing the model forbids would not parse.
      const parsed = ContestConfigTemplateDtoSchema.shape.configuration.safeParse({ ...seededRulesOf(template.id), scoring: scoringOf(template.id) });
      if (!parsed.success) {
        return [`${template.templateKey}: rules and scoring do not parse as its contest type's`];
      }
      const rules = parsed.data;
      const found: string[] = [];
      if (rules.contestType !== template.contestType) {
        found.push(`${template.templateKey}: ${rules.contestType} rules on a ${template.contestType} template`);
      }
      // A squares contest scores by the quarters its boxes win, and pick'em and survivor by their
      // own picks; every other contest type by a participant scoring definition (#2018).
      const { scoringDefinition } = scoringOf(template.id);
      if (!scoringDefinitionsFor(rules.contestType).includes(scoringDefinition)) {
        found.push(`${template.templateKey}: a ${rules.contestType} template scored by ${scoringDefinition}`);
      }
      return found;
    });

    expect(problems).toEqual([]);
  });

  it('counts no more scores than an entry holds: a tiered preset on its league\'s tier profile\'s tiers, a budget roster, or a draw\'s hand', async () => {
    const templates = await activeTemplates();

    const problems = templates.flatMap((template) => {
      const rules = seededRulesOf(template.id);
      const held = (() => {
        switch (rules.contestType) {
          // A Clutch Card picks from its league's player tier set (#2030); a league offering it names a RATING-first profile of equal groups.
          case ContestType.CLUTCH_CARD:
            return getTieredRosterSize(template.sportLeague.playerPlatformTierProfile?.tierCount ?? 0, rules.picksPerTier);
          case ContestType.TIERED:
            return getTieredRosterSize(
              // A RANGES profile has one tier per range and no tier count (#2160).
              template.sportLeague.platformTierProfile.tierCount ?? template.sportLeague.platformTierProfile._count.ranges,
              rules.picksPerTier,
            );
          case ContestType.BUDGET_PICK:
            return rules.rosterSize;
          case ContestType.RANDOM_DRAW:
            return rules.picksPerEntry;
          case ContestType.PICK_EM:
          case ContestType.BRACKET:
          case ContestType.SURVIVOR:
          case ContestType.SQUARES:
            // A prediction or squares preset holds no lineup and counts no scores: nothing to compare.
            return null;
          default:
            return assertNever(rules, 'contest type');
        }
      })();
      if (
        held === null
        || rules.contestType === ContestType.PICK_EM
        || rules.contestType === ContestType.BRACKET
        || rules.contestType === ContestType.SURVIVOR
        || rules.contestType === ContestType.SQUARES
      ) return [];
      return rules.countedScores > held ? [`${template.templateKey}: counts ${rules.countedScores} of ${held}`] : [];
    });

    expect(problems).toEqual([]);
  });

  it('gives every tiered template a budget twin in its league, over the same slots with the same roster size, counted scores and scoring, with no exceptions', async () => {
    const templates = await activeTemplates();
    const rulesOf = (template: (typeof templates)[number]) => seededRulesOf(template.id);
    const slotsOf = (template: (typeof templates)[number]) => template.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort().join(',');

    const untwinned = templates.flatMap((template) => {
      const rules = rulesOf(template);
      if (rules.contestType !== ContestType.TIERED) return [];
      const profile = template.sportLeague.platformTierProfile;
      const held = getTieredRosterSize(profile.tierCount ?? profile._count.ranges, rules.picksPerTier);
      const twinned = templates.some((other) => {
        if (other.sportLeagueId !== template.sportLeagueId || slotsOf(other) !== slotsOf(template)) return false;
        const budget = rulesOf(other);
        return budget.contestType === ContestType.BUDGET_PICK
          && budget.rosterSize === held
          && budget.countedScores === rules.countedScores
          && JSON.stringify(scoringOf(other.id)) === JSON.stringify(scoringOf(template.id));
      });
      return twinned ? [] : [`${template.sportLeague.urlSegment}/${template.templateKey}`];
    }).sort();

    // A new tiered template comes with its budget twin (#2164 twinned the last of them).
    expect(untwinned).toEqual([]);
  });

  it('starts every sport league\'s tier and pricing profiles with the same source, so tiers and prices agree on who is best (#2160)', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      select: {
        name: true,
        platformTierProfile: { select: { code: true, sources: { orderBy: { orderIndex: 'asc' }, take: 1, select: { basis: true } } } },
        pricingProfile: true,
      },
    });

    const disagreeing = leagues.flatMap(({ name, platformTierProfile: tiers, pricingProfile }) => {
      const tierFirst = tiers.sources.at(0)?.basis;
      const priceFirst = pricingProfileDefinitions.definitionOf(pricingProfile).sources.at(0);
      return tierFirst !== undefined && tierFirst === priceFirst ? [] : [`${name}: ${tiers.code} starts with ${tierFirst ?? 'nothing'}, ${pricingProfile} with ${priceFirst ?? 'nothing'}`];
    });

    expect(leagues.length).toBeGreaterThan(30);
    expect(disagreeing).toEqual([]);
  });

  // Roster presets only: a pick'em contest (#716) is set up without a template, so its selection
  // type, a PREDICTION one, has no ROSTER preset to find. A league played only in weeks (the
  // Premier League, #787) hosts no roster contest, as roster formats are played on a knockout.
  it('gives each seeded sport league a roster default and a sweepstakes preset, every league keeping its random draw (#2164, #2971)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { active: true, contestType: { in: ROSTER_CONTEST_TYPES } },
    });
    const leagues = await getPrisma().sportLeague.findMany({ include: { sport: true }, orderBy: { name: 'asc' } });

    // What the create page offers for an event: its league's own presets.
    const scopes = leagues.filter((league) => SCORED_SPORTS.includes(league.sport.sport) && !LEAGUES_PLAYED_ONLY_IN_WEEKS.includes(league.name)).map((league) => ({
      name: league.name,
      sport: league.sport.sport,
      offered: templates.filter((template) => template.sportLeagueId === league.id),
    }));

    const problems = scopes.flatMap(({ name, offered }) => [
      ...(offered.some((template) => template.isDefault) ? [] : [`${name}: no default preset`]),
      ...(!offered.some((template) => template.contestType === ContestType.RANDOM_DRAW)
        ? [`${name}: no ${ContestType.RANDOM_DRAW} preset`]
        : []),
    ]);

    expect(scopes.map(({ name }) => name)).toEqual(expect.arrayContaining(['IndyCar', "UCI Women's WorldTour", 'World Marathon Majors (women)']));
    expect(problems).toEqual([]);
  });
});

/**
 * A seeded league of the sport, read back through the sport league repository: the migration names
 * it, so the test finds its row by that name, then reads it as the app does, by id.
 */
function seededLeagueReader(sportId: string) {
  const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;
  return async (name: string) => {
    const { id } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { sportId_name: { sportId, name } }, select: { id: true } });
    return sportLeagues.findSettings(id);
  };
}

// The NBA and WNBA playoffs (#706): two more basketball sport leagues, data only, each with its own
// round names and knockout presets sized to its bracket.
describe('The seeded NBA and WNBA leagues and their knockout templates', () => {
  it('seeds the NBA and WNBA playoffs as fixed slots that name their own rounds, and the NCAA tournament\'s with March Madness names', async () => {
    await expect(knockoutDefinitions('NBA')).resolves.toEqual([
      ['Play-In Tournament', 'PLAY_IN', 'FIXED'], ['First Round', 'ROUND_OF_16', 'FIXED'], ['Conference Semifinals', 'QUARTERFINAL', 'FIXED'],
      ['Conference Finals', 'SEMIFINAL', 'FIXED'], ['NBA Finals', 'FINAL', 'FIXED'],
    ]);
    await expect(knockoutDefinitions('WNBA')).resolves.toEqual([['First Round', 'QUARTERFINAL', 'FIXED'], [null, 'SEMIFINAL', 'FIXED'], ['WNBA Finals', 'FINAL', 'FIXED']]);
    await expect(knockoutDefinitions('NCAA Men\'s Basketball')).resolves.toEqual([
      ['First Four', 'PLAY_IN', 'FIXED'], [null, 'ROUND_OF_64', 'FIXED'], [null, 'ROUND_OF_32', 'FIXED'], ['Sweet 16', 'ROUND_OF_16', 'FIXED'],
      ['Elite Eight', 'QUARTERFINAL', 'FIXED'], ['Final Four', 'SEMIFINAL', 'FIXED'], ['National Championship', 'FINAL', 'FIXED'],
    ]);
  });

  it.each([
    { league: 'NBA', prefix: 'nba', roundValues: [1, 2, 4, 8], rosterPicks: 3 },
    { league: 'WNBA', prefix: 'wnba', roundValues: [1, 2, 4], rosterPicks: null },
  ])('gives the $league Straight up, Escalating and Full random draws, Full the default, and a pick-3 tiered and budget pair only on a playoff of more than eight teams (#2164)', async ({ league, prefix, roundValues, rosterPicks }) => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { sport: { sport: Sport.BASKETBALL }, name: league }, contestType: { in: TEAM_ROSTER_CONTEST_TYPES } },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(templates.map((template) => [template.templateKey, template.contestType, template.isDefault])).toEqual([
      ...(rosterPicks === null ? [] : [[`${prefix}-budget-pick-${rosterPicks}`, ContestType.BUDGET_PICK, true]]),
      [`${prefix}-random-draw-doubling`, ContestType.RANDOM_DRAW, false],
      [`${prefix}-random-draw-doubling-upset-bonus`, ContestType.RANDOM_DRAW, true],
      [`${prefix}-random-draw-straight-up`, ContestType.RANDOM_DRAW, false],
      ...(rosterPicks === null ? [] : [[`${prefix}-tiered-pick-${rosterPicks}`, ContestType.TIERED, true]]),
    ]);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
      if (!template.templateKey.endsWith('-straight-up')) expect(roundPointsOf(scoringOf(template.id), roundValues.length)).toEqual(roundValues);
      if (rules.contestType === ContestType.BUDGET_PICK) expect([rules.rosterSize, rules.countedScores]).toEqual([rosterPicks, rosterPicks]);
    }
  });
});

// NCAA men's football (#707, renamed in #2143): a football sport league, data only, whose College
// Football Playoff has its own round names, its own six tiers and knockout presets for its four rounds.
describe('The seeded NCAA Men\'s Football league and its knockout templates', () => {
  it('seeds NCAA Men\'s Football with its College Football Playoff tiered by seed (#2164), its playoff rounds named on its slots', async () => {
    const football = await getPrisma().sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL } });
    const seeded = seededLeagueReader(football.id);

    const [cfp, nfl] = await Promise.all([seeded('NCAA Men\'s Football'), seeded('NFL')]);

    const platformTierProfileCodes = new Map((await getPrisma().platformTierProfile.findMany()).map((profile) => [profile.id, profile.code]));
    expect(platformTierProfileCodes.get(cfp?.platformTierProfileId ?? '')).toBe('SEEDS_4_8_12');
    await expect(knockoutDefinitions('NCAA Men\'s Football')).resolves.toEqual([
      ['First Round', 'ROUND_OF_16', 'FIXED'], [null, 'QUARTERFINAL', 'FIXED'], [null, 'SEMIFINAL', 'FIXED'], ['National Championship', 'FINAL', 'FIXED'],
    ]);
    // The NFL names a playoff-seeds tier profile of its own field's size.
    expect(platformTierProfileCodes.get(nfl?.platformTierProfileId ?? '')).toBe('SEEDS_2_4_REST');
  });

  it('gives the College Football Playoff one pick-3 tiered and one pick-3 budget template and Straight up, Escalating and Full random draws, Full the default, on round values 1, 2, 4, 8 but Straight up\'s 1 a round (#2164)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { urlSegment: 'ncaamf' }, contestType: { in: TEAM_ROSTER_CONTEST_TYPES }, slots: { some: { definition: { competition: { code: 'CFP' } } } } },
      orderBy: [{ templateKey: 'asc' }],
    });

    expect(templates.map((template) => [template.templateKey, template.contestType, template.isDefault])).toEqual([
      ['cfp-budget-pick-3', ContestType.BUDGET_PICK, true],
      ['cfp-random-draw-doubling', ContestType.RANDOM_DRAW, false],
      ['cfp-random-draw-doubling-upset-bonus', ContestType.RANDOM_DRAW, true],
      ['cfp-random-draw-straight-up', ContestType.RANDOM_DRAW, false],
      ['cfp-tiered-pick-3', ContestType.TIERED, true],
    ]);
    for (const template of templates) {
      const rules = seededRulesOf(template.id);
      expect(scoringOf(template.id)).toEqual(knockoutPresetScoring(template.templateKey));
      if (rules.contestType === ContestType.TIERED) expect([rules.picksPerTier, rules.countedScores]).toEqual([1, 3]);
      if (rules.contestType === ContestType.BUDGET_PICK) expect([rules.rosterSize, rules.countedScores]).toEqual([3, 3]);
    }
  });

  it('gives the bowls pick\'em straight up (the league\'s pick\'em default) and against the spread, squares and a Straight up sweepstakes, and the conference title games the same but the sweepstakes, each covering only its own competition\'s slot, with no tiered or budget template', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { urlSegment: 'ncaamf' }, slots: { some: { definition: { competition: { code: { in: ['BOWLS', 'CONFERENCE_CHAMPIONSHIPS'] } } } } } },
      include: { slots: { select: { definition: { select: { key: true, competition: { select: { code: true } } } } } } },
      orderBy: [{ sortOrder: 'asc' }],
    });

    expect(templates.map((template) => [
      template.templateKey,
      template.contestType,
      template.isDefault,
      template.slots.map((slot) => `${slot.definition.competition.code} ${slot.definition.key}`),
    ])).toEqual([
      ['bowls-pick-em-straight-up', ContestType.PICK_EM, true, ['BOWLS BOWLS']],
      ['bowls-pick-em-against-the-spread', ContestType.PICK_EM, false, ['BOWLS BOWLS']],
      ['bowls-squares', ContestType.SQUARES, false, ['BOWLS BOWLS']],
      ['conference-championships-pick-em-straight-up', ContestType.PICK_EM, false, ['CONFERENCE_CHAMPIONSHIPS CONFERENCE_CHAMPIONSHIPS']],
      ['conference-championships-pick-em-against-the-spread', ContestType.PICK_EM, false, ['CONFERENCE_CHAMPIONSHIPS CONFERENCE_CHAMPIONSHIPS']],
      ['conference-championships-squares', ContestType.SQUARES, false, ['CONFERENCE_CHAMPIONSHIPS CONFERENCE_CHAMPIONSHIPS']],
      ['bowls-random-draw-straight-up', ContestType.RANDOM_DRAW, false, ['BOWLS BOWLS']],
    ]);
    expect(templates.every((template) => template.coverageMode === TemplateCoverageMode.ONE_SLOT)).toBe(true);
    const pickEm = templates.filter((template) => template.contestType === ContestType.PICK_EM);
    expect(pickEm.map((template) => contestPickBasis(scoringOf(template.id)))).toEqual([
      GamePickBasis.STRAIGHT_UP, GamePickBasis.AGAINST_THE_SPREAD, GamePickBasis.STRAIGHT_UP, GamePickBasis.AGAINST_THE_SPREAD,
    ]);
    // The sweepstakes deals one bowl team each, and a bowl win scores its one round value.
    const sweepstakesTemplate = expectDefined(templates.find((template) => template.contestType === ContestType.RANDOM_DRAW), 'the bowls sweepstakes');
    expect(seededRulesOf(sweepstakesTemplate.id)).toMatchObject({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 });
    expect(scoringOf(sweepstakesTemplate.id)).toEqual(knockoutPresetScoring(sweepstakesTemplate.templateKey));
  });
});

// Create contest starts every format on a template (#802): a sport league offers exactly one
// default for each format it hosts, so a commissioner never starts from blank rules. Which formats
// a league hosts is its templates' to say (#2164 removed some formats from some leagues).
/** Leagues with no knockout events: a season of weeks and nothing else. */
const LEAGUES_PLAYED_ONLY_IN_WEEKS: readonly string[] = ['Premier League'];

/** What Create contest calls each format, which every template's name starts with. */
const FORMAT_NAMES = Object.fromEntries(
  Object.values(ContestType).map((contestType) => [contestType, enumLabel('ContestType', contestType)]),
) as Record<ContestType, string>;

describe('Every seeded sport league\'s default templates and their names (#802)', () => {
  it('offers each sport league exactly one default for every format it has templates for, whatever kind of event it is played on (#2010)', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ where: { active: true }, include: { sportLeague: true } });

    const defaultsByFormat = new Map<string, number>();
    for (const template of templates) {
      const key = `${template.sportLeague.urlSegment} ${template.contestType}`;
      defaultsByFormat.set(key, (defaultsByFormat.get(key) ?? 0) + (template.isDefault ? 1 : 0));
    }

    expect([...defaultsByFormat.keys()]).toEqual(expect.arrayContaining(['nfl TIERED', 'nba RANDOM_DRAW', 'f1 BUDGET_PICK']));
    expect([...defaultsByFormat].filter(([, defaults]) => defaults !== 1).map(([key, defaults]) => `${key}: ${defaults} defaults`)).toEqual([]);
  });

  it('names every template "<Format>: <how you pick>, <how it scores>" in its own format\'s words, under 60 characters with no full stop', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ where: { active: true }, orderBy: { templateKey: 'asc' } });

    const problems = templates.flatMap((template) => {
      const format = FORMAT_NAMES[template.contestType];
      const found: string[] = [];
      if (!new RegExp(`^${format}( (majors|Slams) pool)?: \\S`).test(template.name)) found.push(`${template.templateKey}: "${template.name}" does not start "${format}: "`);
      if (template.name.length >= 60) found.push(`${template.templateKey}: name is ${template.name.length} characters`);
      if (template.name.endsWith('.')) found.push(`${template.templateKey}: name ends with a full stop`);
      return found;
    });

    expect(problems).toEqual([]);
  });

  it('describes every template in one or two plain sentences of at most 220 characters, with no setup jargon', async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({ where: { active: true }, orderBy: { templateKey: 'asc' } });

    const problems = templates.flatMap((template) => {
      const { description, templateKey } = template;
      // A sentence ends at a full stop after a lowercase letter or a digit, so "U.S. Open" is not two.
      const sentences = description.split(/(?<=[a-z0-9][.!?])\s+/).filter((sentence) => sentence.length > 0);
      const found: string[] = [];
      if (description.length > 220) found.push(`${templateKey}: description is ${description.length} characters`);
      if (sentences.length > 2) found.push(`${templateKey}: description has ${sentences.length} sentences`);
      if (!description.endsWith('.')) found.push(`${templateKey}: description does not end with a full stop`);
      if (/\b(template|preset|config|entry total)\b/i.test(description)) found.push(`${templateKey}: description uses setup jargon`);
      return found;
    });

    expect(problems).toEqual([]);
  });
});

/** The field sizes each sport league's committed sets state, smallest first, by URL segment: its events' full fields as last season played them. */
function committedFieldSizes(): Map<string, number[]> {
  const sizes = new Map<string, Set<number>>();
  for (const { manifest, documents } of setFoldersAt(COMMITTED_SETS, '.').map((folder) => readCommittedSet(folder))) {
    for (const { document } of documents) {
      if (document.kind !== 'FIELD') continue;
      const ofLeague = sizes.get(manifest.sportLeagueUrlSegment) ?? new Set<number>();
      sizes.set(manifest.sportLeagueUrlSegment, ofLeague.add(document.event.participants.length));
    }
  }
  return new Map([...sizes].map(([league, found]) => [league, [...found].sort((left, right) => left - right)]));
}

describe('Every seeded budget setup\'s prices (#4428)', () => {
  it('prices the best roster over the budget and the cheapest under it, on every full field its sport league played last season', async () => {
    const fieldSizes = committedFieldSizes();
    const leagues = new Map((await getPrisma().sportLeague.findMany({ select: { id: true, urlSegment: true, pricingProfile: true } })).map((league) => [league.id, league]));
    const checked: string[] = [];
    const problems: string[] = [];
    for (const { templateKey, sportLeagueId, rules } of await everySeededTemplate()) {
      if (rules.contestType !== ContestType.BUDGET_PICK) continue;
      const league = expectDefined(leagues.get(sportLeagueId));
      const profile = pricingProfileDefinitions.definitionOf(league.pricingProfile);
      for (const size of expectDefined(fieldSizes.get(league.urlSegment), league.urlSegment)) {
        checked.push(templateKey);
        const prices = priceFieldInBands(profile, Array.from({ length: size }, (_, place) => place), rules.rosterSize).map((row) => row.price);
        const total = (roster: readonly number[]) => roster.reduce((sum, price) => sum + price, 0);
        const [best, cheapest] = [total(prices.slice(0, rules.rosterSize)), total(prices.slice(-rules.rosterSize))];
        if (best <= profile.budget || cheapest >= profile.budget) problems.push(`${templateKey}: a field of ${String(size)} prices its best ${String(rules.rosterSize)} at ${String(best)} and its cheapest at ${String(cheapest)}`);
      }
    }

    expect(new Set(checked).size).toBeGreaterThan(20);
    expect(problems).toEqual([]);
  });
});

// Every sport league can be tried by hand end to end (rules/architecture-rules.md §6 *Manual-testing
// seed data goes through the admin API*): the migrations seed it, so a committed test data set of
// its last season as played has to load it (#3290). Test cleanup keeps only the leagues a template
// names, so in practice this checks every league with a template, as the suite above does.
describe('Every seeded sport league\'s test data', () => {
  it('has a committed test data set of its last season as played for every sport league the migrations seed, so no league reaches QA with nothing to try', async () => {
    const covered = new Set(setFoldersAt(COMMITTED_SETS, '.').map((folder) => readCommittedSet(folder).manifest.sportLeagueUrlSegment));
    const leagues = await getPrisma().sportLeague.findMany({ select: { urlSegment: true }, orderBy: { urlSegment: 'asc' } });

    expect(leagues.map((league) => league.urlSegment).filter((segment) => !covered.has(segment))).toEqual([]);
  });
});

/** The switched-on sport leagues' ids: whose active templates Create contest can offer. */
async function switchedOnSportLeagueIds(): Promise<string[]> {
  return (await getPrisma().sportLeague.findMany({ where: { isActive: true }, select: { id: true } })).map((league) => league.id);
}

describe('Seeded template coverage (#2010)', () => {
  /** Every active template of the switched-on sport leagues, whole: what Create contest can offer. */
  const templates = async () => integrationAdapters().contestSetups.findActiveSetupsOfLeagues(await switchedOnSportLeagueIds());
  /** Every seeded template, switched off or in a switched-off league too: each is held to the same checks (#2153). */
  const everyTemplate = everySeededTemplate;

  it('gives every seeded template, active or not and in an active or a switched-off league, slots its coverage mode and contest type allow: ALL_LISTED and FROM_SLOT within one competition, ALL_LISTED within one event, a bracket only on knockout slots', async () => {
    const leagues = new Map((await getPrisma().sportLeague.findMany({ select: { id: true, isActive: true } })).map((league) => [league.id, league.isActive]));
    const all = await everyTemplate();
    const problems = all.flatMap((template) => {
      const problem = templateCoverageProblem(template, template.slots.map((slot) => ({ ...slot, kindDefinition: kindDefinitionOf(slot.slotKind) })));
      return problem === null ? [] : [`${template.templateKey}: ${problem}`];
    });

    // Switched-off leagues' templates are read too: the tennis tours are off.
    expect(all.some((template) => leagues.get(template.sportLeagueId) === false)).toBe(true);
    expect(problems).toEqual([]);
  });

  it('gives every seeded template, in an active or a switched-off league, at least one slot to cover, with no exceptions, so each has a slot a contest can be created on once its Season slots exist (#2167)', async () => {
    const prisma = getPrisma();
    const leagues = new Map((await prisma.sportLeague.findMany({ select: { id: true, isActive: true } })).map((league) => [league.id, league.isActive]));
    const all = await everyTemplate();
    const withoutSlots = all.filter((template) => template.slots.length === 0).map((template) => template.templateKey).sort();

    expect(new Set(all.map((template) => leagues.get(template.sportLeagueId)))).toEqual(new Set([true, false]));
    expect(withoutSlots).toEqual([]);
  });

  it("maps the NFL's templates to its slots: pick'em one week, survivor from a week on, a bracket and the roster pools across the postseason, squares on any one postseason game slot", async () => {
    const nfl = await getPrisma().sportLeague.findFirstOrThrow({ where: { name: 'NFL' } });
    const coverage = Object.fromEntries((await templates())
      .filter((template) => template.sportLeagueId === nfl.id)
      .map((template) => [template.templateKey, [template.coverageMode, [...new Set(template.slots.map((slot) => slot.phase))].sort()]]));

    expect(coverage).toMatchObject({
      'nfl-pick-em-straight-up': [TemplateCoverageMode.ONE_SLOT, [LeaguePhase.REGULAR]],
      'nfl-survivor': [TemplateCoverageMode.FROM_SLOT, [LeaguePhase.REGULAR]],
      'nfl-playoff-survivor': [TemplateCoverageMode.FROM_SLOT, [LeaguePhase.POSTSEASON]],
      'nfl-bracket-doubling': [TemplateCoverageMode.ALL_LISTED, [LeaguePhase.POSTSEASON]],
      'nfl-tiered-pick-3': [TemplateCoverageMode.ALL_LISTED, [LeaguePhase.POSTSEASON]],
      'nfl-budget-pick-3': [TemplateCoverageMode.ALL_LISTED, [LeaguePhase.POSTSEASON]],
      'nfl-squares': [TemplateCoverageMode.ONE_SLOT, [LeaguePhase.POSTSEASON]],
    });
  });

  it.each([
    ['NFL', 'POSTSEASON', 'nfl-playoff-pick-em', 'nfl-pick-em-straight-up', 'nfl-pick-em-confidence'],
    ['NCAA Men\'s Football', 'CFP', 'cfp-pick-em', 'bowls-pick-em-straight-up', 'nfl-pick-em-confidence'],
  ])('gives %s a playoff pick\'em straight up and with confidence over every round of its %s competition, from a starting round on, neither a default, each playing by a weekly pick\'em\'s rules and scoring (#2971 slice E)', async (name, competitionCode, prefix, straightUpSource, confidenceSource) => {
    const prisma = getPrisma();
    const rounds = (await prisma.sportLeagueCompetitionSlot.findMany({ where: { sportLeague: { name }, competition: { code: competitionCode } }, select: { id: true } })).map((slot) => slot.id).sort();
    const keyed = async (templateKey: string) => prisma.contestConfigTemplate.findFirstOrThrow({ where: { templateKey }, select: { id: true, contestType: true, coverageMode: true, isDefault: true, sportLeague: { select: { name: true } }, slots: { select: { sportLeagueCompetitionSlotId: true } } } });

    for (const [kind, source] of [['straight-up', straightUpSource], ['confidence', confidenceSource]] as const) {
      const template = await keyed(`${prefix}-${kind}`);
      expect([template.sportLeague.name, template.contestType, template.coverageMode, template.isDefault, template.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort()])
        .toEqual([name, ContestType.PICK_EM, TemplateCoverageMode.FROM_SLOT, false, rounds]);
      const from = await keyed(source);
      expect([seededRulesOf(template.id), scoringOf(template.id)]).toEqual([seededRulesOf(from.id), scoringOf(from.id)]);
    }
    expect(rounds).toHaveLength(4);
  });

  it('keeps one tournament per golf and tennis contest: every PGA TOUR and ATP template covers its tournaments one at a time, survivor from one on', async () => {
    const leagues = await getPrisma().sportLeague.findMany({ where: { name: { in: ['PGA TOUR', 'ATP'] } }, select: { id: true } });
    const ours = (await templates()).filter((template) => leagues.some((league) => league.id === template.sportLeagueId));

    expect(ours.length).toBeGreaterThan(0);
    expect(ours.filter((template) => template.coverageMode !== (template.contestType === ContestType.SURVIVOR ? TemplateCoverageMode.FROM_SLOT : TemplateCoverageMode.ONE_SLOT)).map((template) => template.templateKey)).toEqual([]);
    expect(ours.filter((template) => !template.slots.every((slot) => slot.slotKind === SlotKind.TOURNAMENT)).map((template) => template.templateKey)).toEqual([]);
  });

  it('refuses a second default of one contest type in one sport league, so Create contest starts on one', async () => {
    const prisma = getPrisma();
    const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { isDefault: true, active: true } });

    await expect(prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        sportLeagueId: seeded.sportLeagueId, coverageMode: seeded.coverageMode, contestType: seeded.contestType,
        templateKey: `second-default-${seeded.id}`, name: 'Second default', description: 'Refused', sortOrder: 99, isDefault: true, rulesConfigurationId: await copiedTemplateRulesConfigurationId(prisma, seeded.rulesConfigurationId),
      },
    })).rejects.toThrow();
  });

  it('refuses a second template with the same key and contest type in one sport league, and takes that key for another contest type', async () => {
    const prisma = getPrisma();
    const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { active: true } });
    const copyOf = async (contestType: typeof seeded.contestType) => prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        sportLeagueId: seeded.sportLeagueId, coverageMode: seeded.coverageMode, contestType, templateKey: seeded.templateKey,
        name: 'Same key', description: 'Copy', sortOrder: 99, isDefault: false, rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(contestType)),
      },
    });

    await expect(copyOf(seeded.contestType)).rejects.toThrow();
    const otherType = seeded.contestType === ContestType.TIERED ? ContestType.PICK_EM : ContestType.TIERED;
    const other = await copyOf(otherType);
    try {
      expect([other.templateKey, other.contestType]).toEqual([seeded.templateKey, otherType]);
    } finally {
      await prisma.contestConfigTemplate.delete({ where: { id: other.id } });
    }
  });

  it('refuses deleting a slot definition a template covers or a Season slot plays, so no contest or template loses its slot', async () => {
    const prisma = getPrisma();
    const covered = await prisma.contestConfigTemplateSlot.findFirstOrThrow({ select: { sportLeagueCompetitionSlotId: true } });
    const played = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ select: { sportLeagueCompetitionSlotId: true } });

    await expect(prisma.sportLeagueCompetitionSlot.delete({ where: { id: covered.sportLeagueCompetitionSlotId } })).rejects.toThrow();
    await expect(prisma.sportLeagueCompetitionSlot.delete({ where: { id: played.sportLeagueCompetitionSlotId } })).rejects.toThrow();
  });
});

// The template data pass (#2164, Derek's review of 2026-11-26), held as rules over the model
// rather than league by league: a field has seeds when its league's tier profile orders by SEED,
// and a playoff is more than eight teams when it has a round of 16 or an earlier round.
/** NCAA soccer keeps one random draw (Full) and one bracket (Escalating): low expected interest (Derek, 2026-11-26). */
const LEAGUES_WITH_ONE_KNOCKOUT_TEMPLATE_EACH: readonly string[] = ['ncaams', 'ncaaws'];
const ROUNDS_OF_A_FIELD_OVER_EIGHT: readonly SlotKind[] = [SlotKind.ROUND_OF_64, SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16];

type KnockoutVariant = 'STRAIGHT_UP' | 'ESCALATING' | 'FULL';

describe('Seeded knockout templates follow the template review (#2164)', () => {
  async function knockoutTemplates() {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: { in: [ContestType.RANDOM_DRAW, ContestType.BRACKET] } },
      include: {
        sportLeague: { select: { urlSegment: true, platformTierProfile: { select: { sources: { select: { basis: true } } } } } },
        slots: { select: { definition: { select: { slotKind: true, sportLeagueCompetitionId: true, competition: { select: { eventGrouping: true, leaguePhase: true } } } } } },
      },
      orderBy: [{ sportLeague: { urlSegment: 'asc' } }, { sortOrder: 'asc' }],
    });
    return templates.flatMap((template) => {
      const rules = seededRulesOf(template.id);
      if (rules.contestType !== ContestType.RANDOM_DRAW && rules.contestType !== ContestType.BRACKET) return [];
      const scoring = scoringOf(template.id);
      if (scoring.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) return [];
      const { roundMultiplier, upsetBonusPerSeed } = scoring.settings;
      const variant: KnockoutVariant = upsetBonusPerSeed > 0 ? 'FULL' : roundMultiplier === 1 ? 'STRAIGHT_UP' : 'ESCALATING';
      return [{ template, rules, variant, seeded: template.sportLeague.platformTierProfile.sources.some((source) => source.basis === 'SEED') }];
    });
  }

  it('gives every knockout random draw and bracket Straight up, Escalating and Full where the field has seeds, Full the default, and Straight up and Escalating where it has none, Escalating the default; and a slate of one-off games Straight up alone, never the default (#2225)', async () => {
    const templates = await knockoutTemplates();
    // Each competition's knockout templates (#2153), or each set a template picks one slot from (a tennis tour's Slams).
    const groups = new Map<string, typeof templates>();
    const formatOf = (template: (typeof templates)[number]['template']) => `${template.sportLeague.urlSegment} ${template.contestType}`;
    const wholeSeasonFormats = new Set(templates.filter((entry) => entry.template.coverageMode === TemplateCoverageMode.SEASON).map((entry) => formatOf(entry.template)));
    for (const entry of templates) {
      const competitions = [...new Set(entry.template.slots.map((slot) => slot.definition.sportLeagueCompetitionId))].sort((a, b) => a.localeCompare(b)).join('+');
      const key = `${entry.template.sportLeague.urlSegment} ${competitions} ${entry.template.contestType}`;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }

    const problems = [...groups].flatMap(([key, group]) => {
      const [{ template, seeded }] = group;
      const oneEach = LEAGUES_WITH_ONE_KNOCKOUT_TEMPLATE_EACH.includes(template.sportLeague.urlSegment);
      // A TOURNAMENT slot of a competition held as one event scores a slate of one-off games (a
      // season's bowls), each game its own final: a win is 1, so only Straight up applies, and the
      // league's playoff keeps its default. A tennis tour's tournaments are an event each, each a
      // draw of rounds, so no slate.
      const slate = template.slots.every((slot) => slot.definition.slotKind === SlotKind.TOURNAMENT
        && slot.definition.competition.eventGrouping === EventGrouping.ONE_EVENT);
      const expected: KnockoutVariant[] = slate ? ['STRAIGHT_UP'] : oneEach
        ? [template.contestType === ContestType.RANDOM_DRAW ? 'FULL' : 'ESCALATING']
        : seeded ? ['STRAIGHT_UP', 'ESCALATING', 'FULL'] : ['STRAIGHT_UP', 'ESCALATING'];
      // A league holds one default per contest type: a conference tournament (#2155) leaves it on the league's postseason.
      const conferencePostseason = template.slots.every((slot) => slot.definition.competition.leaguePhase === LeaguePhase.POSTSEASON_CONFERENCE);
      // ...and where a league has whole-Season templates of the type (#2971), on those: its knockout-only set has none.
      const wholeSeason = template.coverageMode === TemplateCoverageMode.SEASON;
      const defaultElsewhere = slate || conferencePostseason || (!wholeSeason && wholeSeasonFormats.has(formatOf(template)));
      const expectedDefaults: KnockoutVariant[] = defaultElsewhere ? [] : [oneEach ? expected[0] : seeded ? 'FULL' : 'ESCALATING'];
      const variants = group.map((entry) => entry.variant);
      const defaults = group.filter((entry) => entry.template.isDefault).map((entry) => entry.variant);
      return [
        ...(JSON.stringify(variants) === JSON.stringify(expected) ? [] : [`${key}: ${variants.join(', ')}, not ${expected.join(', ')}`]),
        ...(JSON.stringify(defaults) === JSON.stringify(expectedDefaults) ? [] : [`${key}: default ${defaults.join(', ') || 'none'}, not ${expectedDefaults.join(', ') || 'none'}`]),
      ];
    });

    expect(groups.size).toBeGreaterThan(40);
    expect(problems).toEqual([]);
  });

  it('offers tiered and budget on a knockout of more than eight teams, one that has a round of 16 or an earlier round, and on none smaller', async () => {
    const draws = (await knockoutTemplates()).filter((entry) => entry.template.contestType === ContestType.RANDOM_DRAW
      // A knockout's draw: no tournament slot, and some knockout slot beside any group matchdays (#2241).
      && entry.template.slots.every((slot) => slot.definition.slotKind !== SlotKind.TOURNAMENT)
      && entry.template.slots.some((slot) => slot.definition.slotKind !== SlotKind.WEEK)
      && !LEAGUES_WITH_ONE_KNOCKOUT_TEMPLATE_EACH.includes(entry.template.sportLeague.urlSegment));
    const competitionIds = [...new Set(draws.flatMap((entry) => entry.template.slots.map((slot) => slot.definition.sportLeagueCompetitionId)))];
    const competitions = await getPrisma().sportLeagueCompetition.findMany({
      where: { id: { in: competitionIds } },
      select: { id: true, sportLeague: { select: { urlSegment: true } }, slots: { select: { slotKind: true } } },
    });
    // A whole-Season roster (#3075) spans the group stage too, and is held to its knockout's pair below.
    const rosterTemplates = await getPrisma().contestConfigTemplate.findMany({
      where: { contestType: { in: [ContestType.TIERED, ContestType.BUDGET_PICK] }, coverageMode: { not: TemplateCoverageMode.SEASON } },
      select: { contestType: true, slots: { select: { definition: { select: { sportLeagueCompetitionId: true } } } } },
    });

    const problems = competitions.flatMap((competition) => {
      const overEight = competition.slots.some((slot) => ROUNDS_OF_A_FIELD_OVER_EIGHT.includes(slot.slotKind));
      const kinds = [...new Set(rosterTemplates
        .filter((template) => template.slots.some((slot) => slot.definition.sportLeagueCompetitionId === competition.id))
        .map((template) => template.contestType))].sort();
      const expected = overEight ? [ContestType.BUDGET_PICK, ContestType.TIERED] : [];
      return JSON.stringify(kinds) === JSON.stringify(expected) ? [] : [`${competition.sportLeague.urlSegment}: ${kinds.join(', ') || 'none'}, not ${expected.join(', ') || 'none'}`];
    });

    expect(competitions.map((competition) => competition.sportLeague.urlSegment)).toEqual(expect.arrayContaining(['nfl', 'pwhl', 'wnba', 'nwsl', 'mls']));
    expect(problems).toEqual([]);
  });

  it('points each playoff at its agreed tier and pricing profiles: seed ranges where seeded, equal groups by odds where not', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      where: { urlSegment: { in: ['nfl', 'ncaamf', 'nba', 'nhl', 'mlb', 'mls', 'ncaamb', 'ncaawb', 'ncaamh', 'world-cup', 'womens-world-cup', 'euro', 'copa-america', 'ucl'] } },
      select: { urlSegment: true, platformTierProfile: { select: { code: true } }, pricingProfile: true },
      orderBy: { urlSegment: 'asc' },
    });

    expect(leagues.map((league) => [league.urlSegment, league.platformTierProfile.code, league.pricingProfile])).toEqual([
      ['copa-america', 'TIERS_4_OF_4_BY_ODDS', 'STANDARD'],
      ['euro', 'TIERS_4_OF_4_BY_ODDS', 'STANDARD'],
      ['mlb', 'SEEDS_2_4_REST', 'STANDARD_BY_SEED'],
      ['mls', 'SEEDS_3_6_REST', 'STANDARD_BY_SEED'],
      ['nba', 'SEEDS_2_5_REST', 'STANDARD_BY_SEED'],
      ['ncaamb', 'REGION_SEED_LINES_4', 'STANDARD_BY_SEED'],
      ['ncaamf', 'SEEDS_4_8_12', 'STANDARD_BY_SEED'],
      ['ncaamh', 'REGION_SEEDS_EACH', 'STANDARD_BY_SEED'],
      ['ncaawb', 'REGION_SEED_LINES_4', 'STANDARD_BY_SEED'],
      ['nfl', 'SEEDS_2_4_REST', 'STANDARD_BY_SEED'],
      ['nhl', 'SEEDS_2_4_REST', 'STANDARD_BY_SEED'],
      ['ucl', 'TIERS_4_OF_4_BY_ODDS', 'STANDARD'],
      ['womens-world-cup', 'TIERS_4_OF_4_BY_ODDS', 'STANDARD'],
      ['world-cup', 'TIERS_4_OF_8_BY_ODDS', 'STANDARD'],
    ]);
  });

  it('leaves every tier of a team playoff with a tiered template at least four teams when its field is full, an entry picking 2 to 4, in every sport league, on or off', async () => {
    const owners = integrationAdapters();
    const leagues = await getPrisma().sportLeague.findMany({ select: { id: true, urlSegment: true } });

    const checked: string[] = [];
    const problems: string[] = [];
    for (const league of leagues) {
      const profile = expectDefined(await owners.platformTierProfiles.findBySportLeague(league.id));
      const fields = await owners.bracketSeats.findPublishedSeatsOfCompetitions(await owners.contestSetups.findSlotDefinitionIdsOfTieredSetups(league.id));
      for (const seats of fields.values()) {
        checked.push(league.urlSegment);
        const thin = findThinPlayoffTier(profile, seats);
        if (thin !== null) problems.push(`${league.urlSegment}: tier ${String(thin.tierNumber)} holds ${String(thin.teamCount)} teams`);
      }
      // An individual sport's field, and one its draw alone states, has no seats and is not under the rule.
      if (fields.size === 0) continue;
      for (const setup of await owners.contestSetups.findSetupsOfSportLeague(league.id)) {
        if (setup.rules.contestType !== ContestType.TIERED) continue;
        const picks = getTieredRosterSize(tierCountOf(profile), setup.rules.picksPerTier);
        if (picks < 2 || picks > 4) problems.push(`${setup.templateKey}: an entry picks ${String(picks)} teams`);
      }
    }

    expect(problems).toEqual([]);
    expect(checked.sort()).toEqual(['euro', 'mlb', 'mls', 'nba', 'ncaamb', 'ncaamf', 'ncaamh', 'ncaawb', 'nfl', 'nhl', 'world-cup']);
  });

  it.each([
    ['SEEDS_4_8_12', 12, [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]],
    ['SEEDS_2_5_REST', 10, [1, 1, 2, 2, 2, 3, 3, 3, 3, 3]],
    ['SEEDS_2_4_REST', 8, [1, 1, 2, 2, 3, 3, 3, 3]],
    ['SEEDS_3_6_REST', 9, [1, 1, 1, 2, 2, 2, 3, 3, 3]],
    ['REGION_SEED_LINES_4', 16, [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]],
    ['REGION_SEEDS_EACH', 4, [1, 2, 3, 4]],
  ] as const)('tiers seeds 1 to %s\'s %i by its seed ranges, seed first, whatever the odds say', async (code, seedCount, tiers) => {
    const profile = await getPrisma().platformTierProfile.findUniqueOrThrow({
      where: { code },
      select: { type: true, sources: { orderBy: { orderIndex: 'asc' }, select: { basis: true } }, ranges: { orderBy: { tierNumber: 'asc' } } },
    });
    const seeds = Array.from({ length: seedCount }, (_, index) => index + 1);

    expect([profile.type, profile.sources.map((source) => source.basis)]).toEqual(['RANGES', ['SEED', 'ODDS', 'RANKING']]);
    expect(placeByLayout({ type: TierProfileType.RANGES, ranges: profile.ranges }, profile.ranges.length, seeds).tierIndexes.map((index) => (index === null ? null : index + 1))).toEqual(tiers);
  });

  it('names no template "Quick pick": random draw is Sweepstakes on screen (#2174)', async () => {
    const names = (await getPrisma().contestConfigTemplate.findMany({ select: { name: true } })).map((template) => template.name);

    expect(names.filter((name) => name.startsWith('Quick pick'))).toEqual([]);
    expect(names.filter((name) => name.startsWith(`${enumLabel('ContestType', ContestType.RANDOM_DRAW)}:`)).length).toBeGreaterThan(30);
  });
});

/**
 * A champion's run through the bracket rounds `slotKinds` names, first round first: one match a
 * round, the champion winning each against a fresh opponent. Each round is one match, so each is
 * decided by its one result.
 */
/** A contest covering every round of `championRun`'s event: each round's slot definition. */
function everyRound(slotKinds: readonly SlotKind[]): ContestRoundCoverage {
  return { slotDefinitionIds: slotKinds.map((slotKind) => roundSlot(slotKind).slotDefinitionId) };
}

function championRun(slotKinds: readonly SlotKind[]): { field: SportEventParticipantView[]; matches: SportEventRoundMatchResults[] } {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.SOCCER);
  const event = store.addEvent({ sport: Sport.SOCCER });
  const team = (name: string) => {
    const participant = store.addParticipant(sport.id, name, { participantType: 'TEAM' });
    return { entry: store.addToField(event.id, participant.id), participant };
  };
  const champion = team('Champion');
  const opponents = slotKinds.map((_, index) => team(`Opponent ${String(index + 1)}`));
  const matches: SportEventRoundMatchResults[] = slotKinds.map((slotKind, index) => legacyMatch({
    id: `match-${String(index + 1)}`,
    sportEventId: event.id,
    roundNumber: index + 1,
    slot: roundSlot(slotKind),
    matchNumber: index + 1,
    homeSportEventParticipantId: champion.entry.id,
    awaySportEventParticipantId: opponents[index].entry.id,
    isNeutralSite: true,
    scheduledDate: null,
    status: MatchStatus.COMPLETED,
    winnerSide: MatchSide.HOME,
    homeScore: 1,
    awayScore: 0,
    homeShootoutScore: null,
    awayShootoutScore: null,
    ending: MatchEnding.PLAYED,
    advancesToMatchId: index + 1 < slotKinds.length ? `match-${String(index + 2)}` : null,
    advancesToSide: index + 1 < slotKinds.length ? MatchSide.HOME : null,
    seedGroupId: null,
    homeSpread: null,
    resultSource: null,
    completedAt: null,
    periodScores: [],
    createdAt: new Date('2030-07-19T19:00:00.000Z'),
    updatedAt: new Date('2030-07-19T21:00:00.000Z'),
  }));
  const field = [champion, ...opponents].map(({ entry, participant }) => ({
    entry,
    participant,
    valuation: null,
    standing: null,
    fieldResults: [],
    affiliatedWithSportLeague: true, holdsSeat: null,
  }));
  return { field, matches };
}

describe('Seeded knockout round points cover every round a template lists', () => {
  /**
   * Every template a knockout round-points contest scores a whole bracket by: it covers all its
   * listed slots, none of them a tournament (an event of its own, whose rounds its slots do not
   * show). Each listed slot is a round of the bracket but the third-place play-off, a match beside
   * the bracket that is no round of it, and a group matchday (a WEEK slot, #2241), after which a
   * team plays on. Spelled out here, apart from the shared rule, so the two check each other.
   */
  async function bracketTemplates() {
    const all = await everySeededTemplate();
    return all.flatMap((template) => {
      const { scoring } = template;
      if (template.coverageMode !== TemplateCoverageMode.ALL_LISTED || scoring.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) return [];
      if (template.slots.some((slot) => slot.slotKind === SlotKind.TOURNAMENT)) return [];
      const rounds = template.slots.filter((slot) => slot.slotKind !== SlotKind.THIRD_PLACE).map((slot) => slot.slotKind);
      // Round n of the bracket scores pointsPerWin × roundMultiplier^(n−1) (#2018).
      const roundValues = rounds.map((_, index) => knockoutRoundPoints(scoring.settings, index + 1));
      return [{ template, settings: scoring.settings, roundValues, rounds }];
    });
  }

  it('lists the play-in round the Champions League bracket template scores first, and starts the MLS one at Round One, whose seat its Wild Card fills, among more than fifty bracket-wide knockout templates', async () => {
    const templates = await bracketTemplates();
    const roundsOf = (templateKey: string) => templates.filter(({ template }) => template.templateKey === templateKey).map(({ rounds }) => rounds);

    expect(templates.length).toBeGreaterThan(50);
    expect(roundsOf('champions-league-bracket-doubling')).toEqual([[SlotKind.PLAY_IN, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL]]);
    // A play-in round is no round of a bracket (#2014): MLS's Wild Card winner is picked as its Round One seat (#3693).
    expect(roundsOf('mls-bracket-doubling')).toEqual([[SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL]]);
  });

  it('scores a champion who wins every round a knockout template lists the sum of each round\'s points, the final its last, in every league', async () => {
    const problems = (await bracketTemplates()).flatMap(({ template, settings, roundValues, rounds }) => {
      const { field, matches } = championRun(rounds);
      const [champion] = scoreKnockoutField(field, matches, settings, everyRound(rounds));
      const expected = roundValues.reduce((total, value) => total + value, 0);
      return champion.score === expected ? [] : [`${template.templateKey}: the champion scores ${String(champion.score)}, not ${String(expected)}`];
    });

    expect(problems).toEqual([]);
  });

  it('lists no group matchday in any knockout template, a soccer tournament\'s group stage being a competition of its own (#2971)', async () => {
    const withMatchdays = (await bracketTemplates()).filter(({ template }) => template.slots.some((slot) => slot.slotKind === SlotKind.WEEK));

    expect(withMatchdays.map(({ template }) => template.templateKey)).toEqual([]);
  });

  it('scores a FIFA World Cup champion 1 point in the Round of 32, doubling each round to 16 in the final, under Escalating', async () => {
    const template = (await bracketTemplates()).find((each) => each.template.templateKey === 'world-cup-random-draw-doubling');
    const { settings, roundValues, rounds } = expectDefined(template, 'the World Cup\'s Escalating random draw');
    const { field, matches } = championRun(rounds);
    const [champion] = scoreKnockoutField(field, matches, settings, everyRound(rounds));

    expect(rounds).toEqual([SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL]);
    expect(roundValues).toEqual([1, 2, 4, 8, 16]);
    expect(champion.score).toBe(31);
  });
});

describe('Against-the-spread pick\'em waits for a spread feed (#2360)', () => {
  it('offers no against-the-spread template on any league, an NFL week included, keeping each of them stored but switched off', async () => {
    const offered = await integrationAdapters().contestSetups.findActiveSetupsOfLeagues(await switchedOnSportLeagueIds());
    const nfl = expectDefined(await getPrisma().sportLeague.findFirst({ where: { sport: { sport: Sport.FOOTBALL }, name: 'NFL' }, select: { id: true } }));
    const nflPickEm = offered.filter((template) => template.sportLeagueId === nfl.id && seededRulesOf(template.id).contestType === ContestType.PICK_EM);

    expect(nflPickEm.length).toBeGreaterThan(0);
    expect(offered.filter((template) => contestPickBasis(template.scoring) === GamePickBasis.AGAINST_THE_SPREAD).map((template) => template.templateKey)).toEqual([]);
    const spreadSetups = await getPrisma().contestConfigTemplate.findMany({ where: { scoringConfiguration: { gamePoints: { pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } }, select: { templateKey: true, active: true }, orderBy: { templateKey: 'asc' } });
    expect(spreadSetups).toEqual([
      { templateKey: 'bowls-pick-em-against-the-spread', active: false },
      { templateKey: 'conference-championships-pick-em-against-the-spread', active: false },
      { templateKey: 'ncaamf-pick-em-against-the-spread', active: false },
      { templateKey: 'nfl-pick-em-against-the-spread', active: false },
    ]);
  });
});

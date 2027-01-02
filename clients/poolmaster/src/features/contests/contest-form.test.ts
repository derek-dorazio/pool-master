import { ContestFormat, ContestType, GamePickBasis, PickEmMode, ScoringDefinition, Sport, sportVocabulary } from '@poolmaster/contract';
import { zCreateContestRequest } from '@poolmaster/contract/sdk/schemas';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import { contestNamePart, contestSetupPart, type ContestSetup } from './contest-form';
import { isPickEmScoring } from './contest-scoring-settings';
import { squaresBoxLimitRulesOf } from './contest-rules/squares';

// What Create and Edit contest send and say for each contest type's rules, from what its form holds.

type Configuration = ContestSetup['configuration'];

const GOLF = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } } as const;
const KNOCKOUT = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 3 } } as const;
const PICK_EM = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
const PLACES = { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }], didNotFinishPoints: 0 } } satisfies Configuration['scoring'];

/** A preset of each contest type, as the API answers its configuration. */
const PRESETS: { [Type in ContestType]: Extract<Configuration, { contestType: Type }> } = {
  TIERED: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 2, scoring: GOLF },
  BUDGET_PICK: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, maxEntriesPerSquad: null, scoring: PLACES },
  RANDOM_DRAW: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2, maxEntriesPerSquad: 1, scoring: GOLF },
  PICK_EM: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null, maxEntriesPerSquad: 1, scoring: PICK_EM },
  BRACKET: { contestType: ContestType.BRACKET, maxEntriesPerSquad: 3, scoring: KNOCKOUT },
  SURVIVOR: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK } },
  SQUARES: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN } },
  CLUTCH_CARD: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1, scoring: { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} } },
};

function setupOf(configuration: Configuration, { limits = {}, ...overrides }: Partial<Omit<ContestSetup, 'configuration'>> & { limits?: Partial<typeof RULES_LIMITS> } = {}) {
  const vocabulary = sportVocabulary(Sport.GOLF);
  return contestSetupPart({
    byeCountsAsWin: false,
    games: { canEndTied: false, periods: null },
    configuration,
    fixedEntryLimit: null,
    rules: { limits: { ...RULES_LIMITS, ...limits }, participant: vocabulary.participant, salaryCap: 50_000, tierCount: 6, tieredRosterChoices: tieredChoices(6, 5) },
    scoring: { contestFormat: ContestFormat.ROSTER, vocabulary },
    ...overrides,
  });
}

describe('a contest form, from a preset and back', () => {
  it.each(Object.values(ContestType))('sends a %s preset left as it is in a request the API accepts, with the preset\'s own rules', (contestType) => {
    const setup = setupOf(PRESETS[contestType]);

    const { configuration } = setup.said(setup.values);
    expect(PRESETS[contestType]).toMatchObject(configuration);
    expect(zCreateContestRequest.shape.configuration.safeParse(configuration).error).toBeUndefined();
  });

  it('sends a tiered contest\'s picks per tier, scores that count and entry limit as typed, an empty limit as no limit', () => {
    const setup = setupOf(PRESETS.TIERED);

    expect(setup.read({ ...setup.values, picksPerTier: 2, countedScores: 9, maxEntriesPerSquad: '' })?.configuration)
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 9, maxEntriesPerSquad: null });
  });

  it('says nothing for members while a rule is missing, and the whole sentence once every rule is there', () => {
    const setup = setupOf(PRESETS.BUDGET_PICK);

    expect(setup.read({ ...setup.values, rosterSize: '' })).toBeNull();
    expect(setup.read({ ...setup.values, placePoints: [] })).toBeNull();
    expect(setup.read(setup.values)?.sentence)
      .toBe('Pick 6 golfers whose prices fit under the $50,000 salary cap. The best 4 scores count. Points by finishing place: 5, 3. No limit on entries per member.');
  });

  it('sends the limit a contest type fixes, with no field to change it', () => {
    const setup = setupOf(PRESETS.SQUARES, { fixedEntryLimit: 1 });

    expect(setup.shape).not.toHaveProperty('maxEntriesPerSquad');
    expect(setup.read({ maxSquaresPerEntry: 4 })?.configuration).toEqual({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 4, maxEntriesPerSquad: 1 });
  });

  it('keeps a pick\'em\'s ranked games empty for every game, and sends how many a league\'s poll ranks once typed', () => {
    const ranked = setupOf(PRESETS.PICK_EM, { limits: { rankedTopNMax: 25 } });

    expect(ranked.values).toMatchObject({ rankedTopN: '' });
    expect(ranked.read(ranked.values)?.configuration).toMatchObject({ rankedTopN: null });
    expect(ranked.read({ ...ranked.values, rankedTopN: 10 })?.configuration).toMatchObject({ rankedTopN: 10 });
    // A league with no poll has no ranked games to set.
    expect(setupOf({ ...PRESETS.PICK_EM, rankedTopN: 25 }).values).toMatchObject({ rankedTopN: null });
  });
});

describe('a contest form\'s scoring', () => {
  it('sends the points typed as places 1 to n, winner first', () => {
    const setup = setupOf(PRESETS.BUDGET_PICK);

    expect(setup.values).toMatchObject({ placePoints: [5, 3], didNotFinishPoints: 0 });
    expect(setup.read({ ...setup.values, placePoints: [10, 6, 4] })?.configuration.scoring).toEqual({
      scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
      settings: { places: [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 4 }], didNotFinishPoints: 0 },
    });
  });

  it('sends a pick\'em\'s points with its setup\'s own pick basis', () => {
    const setup = setupOf(PRESETS.PICK_EM);

    expect(setup.read({ ...setup.values, pointsPerWin: 3 })?.configuration.scoring)
      .toEqual({ scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 3, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } });
    expect(setup.read({ ...setup.values, pointsPerWin: 1001 })).toBeNull();
  });

  it('sends a knockout\'s points as typed, and the points before the knockout rounds as the setup has them', () => {
    const setup = setupOf(PRESETS.BRACKET);

    expect(setup.read({ ...setup.values, pointsPerWin: 10, upsetBonusPerSeed: 1 })?.configuration.scoring)
      .toEqual({ scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 1, nonKnockoutPointsPerWin: 3 } });
  });

  it('sends no scoring for a definition with nothing to set, so the contest keeps its setup\'s', () => {
    const setup = setupOf(PRESETS.TIERED);

    expect(setup.said(setup.values)).toMatchObject({ scoring: GOLF });
    expect(setup.said(setup.values).configuration).not.toHaveProperty('scoring');
  });
});

describe('a contest form\'s name', () => {
  it('starts as suggested and is refused empty', () => {
    const name = contestNamePart('Masters Tournament Tiered', setupOf(PRESETS.TIERED));

    expect(name.read(name.values)).toEqual({ name: 'Masters Tournament Tiered' });
    expect(name.read({ name: '' })).toBeNull();
  });
});

describe('which contest a rule or a scoring is for', () => {
  const otherTypes = Object.values(ContestType).filter((contestType) => contestType !== ContestType.SQUARES);

  it('reads the box limit from a squares contest, and from no other contest type', () => {
    expect(squaresBoxLimitRulesOf(PRESETS.SQUARES)).toEqual({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 });
    expect(otherTypes.map((contestType) => squaresBoxLimitRulesOf(PRESETS[contestType]))).toEqual(otherTypes.map(() => null));
  });

  it('takes only a correct pick scoring that carries its settings as a pick\'em\'s, so not a survivor\'s', () => {
    expect(Object.values(ContestType).filter((contestType) => isPickEmScoring(PRESETS[contestType].scoring))).toEqual([ContestType.PICK_EM]);
  });
});

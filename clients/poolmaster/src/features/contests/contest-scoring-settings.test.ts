import { CONTEST_SCORING_BOUNDS, ContestType, GamePickBasis, ScoringDefinition } from '@poolmaster/shared/domain';
import { describe, expect, it } from 'vitest';
import { EMPTY_SCORING_SETTINGS_VALUES, scoringSettingsUiFor } from './contest-scoring-settings';
import { FinishPositionPointsFields, KnockoutRoundPointsFields } from './contest-scoring-settings-fields';

// Create contest's scoring inputs (#699, #622, #2018): what the form sends, what it refuses with
// the message it shows, and how a preset fills it.

const knockoutUi = scoringSettingsUiFor({ scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } });
const finishUi = scoringSettingsUiFor({ scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } });
const knockoutValues = { ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin: '1', roundMultiplier: '2', upsetBonusPerSeed: '0' };

describe('knockout round points settings', () => {
  it('sends the points per win, the round multiplier and the upset bonus per seed typed', () => {
    expect(knockoutUi.parse({ ...knockoutValues, upsetBonusPerSeed: '3' })).toEqual({
      scoring: { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 3 } },
      error: null,
    });
  });

  it('refuses a blank points per win, a multiplier below 1 and a negative upset bonus, each with its own message', () => {
    expect(knockoutUi.parse({ ...knockoutValues, pointsPerWin: '' }).error).toBe('Points for a win must be a whole number in range.');
    expect(knockoutUi.parse({ ...knockoutValues, roundMultiplier: '0' }).error).toBe('The round multiplier must be a whole number in range.');
    expect(knockoutUi.parse({ ...knockoutValues, upsetBonusPerSeed: '-1' }).error).toBe('The upset bonus per seed must be a whole number in range: 0 is no bonus.');
  });

  it('fills the form from a preset and describes it for members, telling a roster contest that a bye counts as a win', () => {
    const preset = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 } };

    expect(knockoutUi.toValues(preset, EMPTY_SCORING_SETTINGS_VALUES)).toMatchObject({ pointsPerWin: '1', roundMultiplier: '2', upsetBonusPerSeed: '1' });
    expect(knockoutUi.describe(preset, ContestType.TIERED))
      .toBe('A win scores 1 point in the first round, doubled each round after. A bye counts as a win. A win over a better seed adds the seed difference.');
  });

  it('leaves the bye out of a bracket contest\'s description, since a bracket scores picks, not the teams\' wins', () => {
    const preset = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } };

    expect(knockoutUi.describe(preset, ContestType.BRACKET)).toBe('A win scores 1 point in the first round, the same in every round.');
  });

  it('keeps the form as it is for a preset of another definition', () => {
    const golf = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } };

    expect(knockoutUi.toValues(golf, knockoutValues)).toBe(knockoutValues);
    expect(knockoutUi.describe(golf, ContestType.TIERED)).toBeNull();
  });
});

describe('finish position points settings', () => {
  it('sends the points typed as places 1 to n, winner first, with the points for not finishing', () => {
    expect(finishUi.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, placePoints: '5, 3, 1', didNotFinishPoints: '0' })).toEqual({
      scoring: {
        scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
        settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 },
      },
      error: null,
    });
  });

  it('refuses blank place points, a worse place scoring more, and blank points for not finishing', () => {
    expect(finishUi.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, placePoints: '', didNotFinishPoints: '0' }).error)
      .toBe('Enter the points for each place as whole numbers, winner first, such as 5, 3, 1.');
    expect(finishUi.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, placePoints: '1, 3', didNotFinishPoints: '0' }).error).not.toBeNull();
    expect(finishUi.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, placePoints: '5, 3', didNotFinishPoints: '' }).error)
      .toBe('Points for not finishing must be a whole number in range.');
  });

  it('fills the form from a preset and describes the place points for members', () => {
    const preset = {
      scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS,
      settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }], didNotFinishPoints: 0 },
    };

    expect(finishUi.toValues(preset, EMPTY_SCORING_SETTINGS_VALUES)).toMatchObject({ placePoints: '5, 3', didNotFinishPoints: '0' });
    expect(finishUi.describe(preset, ContestType.TIERED)).toBe('Points by finishing place: 5, 3.');
  });
});

describe('scoringSettingsUiFor', () => {
  it('offers the settings of the setup\'s participant scoring definition, and none for one without settings or before a template is chosen', () => {
    expect(knockoutUi.Fields).toBe(KnockoutRoundPointsFields);
    expect(finishUi.Fields).toBe(FinishPositionPointsFields);
    const survivor = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null } as const;
    const squares = { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN } as const;
    const golf = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } } as const;
    for (const none of [survivor, squares, golf, null]) {
      const ui = scoringSettingsUiFor(none);
      expect(ui.Fields).toBeNull();
      expect(ui.parse(EMPTY_SCORING_SETTINGS_VALUES)).toEqual({ scoring: null, error: null });
      expect(ui.toValues(golf, knockoutValues)).toBe(knockoutValues);
      expect(ui.describe(null, ContestType.PICK_EM)).toBeNull();
    }
  });

  it('offers a pick\'em its points for a correct pick, starting from the setup\'s and sending them with the setup\'s pick basis', () => {
    const straightUp = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 2, pickBasis: GamePickBasis.STRAIGHT_UP } } as const;
    const ui = scoringSettingsUiFor(straightUp);

    expect(ui.Fields).not.toBeNull();
    expect(ui.toValues(straightUp, EMPTY_SCORING_SETTINGS_VALUES)).toMatchObject({ pointsPerWin: '2' });
    expect(ui.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin: '3' })).toEqual({
      scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 3, pickBasis: GamePickBasis.STRAIGHT_UP } },
      error: null,
    });
    expect(ui.describe(null, ContestType.PICK_EM)).toBeNull();
  });

  it('never sends a straight-up setup\'s pick\'em against the spread, and keeps an against-the-spread setup\'s basis', () => {
    const againstTheSpread = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
    const straightUp = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } as const;
    const values = { ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin: '1' };

    expect(scoringSettingsUiFor(straightUp).parse(values).scoring).toMatchObject({ settings: { pickBasis: GamePickBasis.STRAIGHT_UP } });
    expect(scoringSettingsUiFor(againstTheSpread).parse(values).scoring).toMatchObject({ settings: { pickBasis: GamePickBasis.AGAINST_THE_SPREAD } });
  });

  it('refuses points for a correct pick outside the shared bounds, or blank', () => {
    const ui = scoringSettingsUiFor({ scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } });
    for (const pointsPerWin of ['', '0', String(CONTEST_SCORING_BOUNDS.pointsPerWin.max + 1), '1.5']) {
      expect(ui.parse({ ...EMPTY_SCORING_SETTINGS_VALUES, pointsPerWin })).toEqual({ scoring: null, error: 'Points for a correct pick must be a whole number in range.' });
    }
  });
});

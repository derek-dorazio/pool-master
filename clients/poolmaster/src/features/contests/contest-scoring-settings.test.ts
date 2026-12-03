import { ContestType, ScoringDefinition } from '@poolmaster/shared/domain';
import { describe, expect, it } from 'vitest';
import { EMPTY_SCORING_SETTINGS_VALUES, SCORING_SETTINGS_UI, scoringSettingsUiFor } from './contest-scoring-settings';

// Create contest's scoring inputs (#699, #622, #2018): what the form sends, what it refuses with
// the message it shows, and how a preset fills it.

const knockoutUi = SCORING_SETTINGS_UI.KNOCKOUT_ROUND_POINTS;
const finishUi = SCORING_SETTINGS_UI.FINISH_POSITION_POINTS;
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
  it('offers the settings of the template\'s participant scoring definition, and none for one without settings or before a template is chosen', () => {
    expect(scoringSettingsUiFor(ScoringDefinition.KNOCKOUT_ROUND_POINTS)).toBe(knockoutUi);
    expect(scoringSettingsUiFor(ScoringDefinition.FINISH_POSITION_POINTS)).toBe(finishUi);
    for (const none of [ScoringDefinition.CORRECT_PICK, ScoringDefinition.SQUARES_PERIOD_WIN, ScoringDefinition.STROKES_TO_PAR_TOTAL, null]) {
      const ui = scoringSettingsUiFor(none);
      expect(ui.Fields).toBeNull();
      expect(ui.parse(EMPTY_SCORING_SETTINGS_VALUES)).toEqual({ scoring: null, error: null });
      expect(ui.toValues({ scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } }, knockoutValues)).toBe(knockoutValues);
      expect(ui.describe(null, ContestType.PICK_EM)).toBeNull();
    }
  });
});

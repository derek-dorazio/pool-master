import { ContestType, GamePickBasis, PickEmMode, ScoringDefinition, type ContestScoring } from '@poolmaster/shared/domain';
import { withScoringOfType } from '../../../packages/core-api/src/mappers/contest-management.mapper';

// A contest's or template's rules and scoring answer as one value typed by contest type (#3379):
// the mapper pairs them, and a stored pairing the model forbids fails the read naming its owner,
// never an answer the web would have to guess at.

const GOLF: ContestScoring = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } };
const KNOCKOUT: ContestScoring = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } };
const PICK_EM: ContestScoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } };
const NO_SETTINGS_PICK: ContestScoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null };
const SQUARES: ContestScoring = { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN };

describe('withScoringOfType', () => {
  it('answers each contest type\'s rules with the scoring it takes, and a survivor\'s or squares\' with its definition alone', () => {
    const tiered = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 } as const;
    expect(withScoringOfType(tiered, GOLF, 'Contest c-1')).toEqual({ ...tiered, scoring: GOLF });
    expect(withScoringOfType(tiered, KNOCKOUT, 'Contest c-1')).toEqual({ ...tiered, scoring: KNOCKOUT });
    expect(withScoringOfType({ contestType: ContestType.BRACKET }, KNOCKOUT, 'Contest c-1')).toEqual({ contestType: ContestType.BRACKET, scoring: KNOCKOUT });
    const pickEm = { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null } as const;
    expect(withScoringOfType(pickEm, PICK_EM, 'Contest c-1')).toEqual({ ...pickEm, scoring: PICK_EM });
    const survivor = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true } as const;
    expect(withScoringOfType(survivor, NO_SETTINGS_PICK, 'Contest c-1')).toEqual({ ...survivor, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK } });
    const squares = { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } as const;
    expect(withScoringOfType(squares, SQUARES, 'Contest c-1')).toEqual({ ...squares, scoring: { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN } });
  });

  it('fails the read naming the contest or template when its stored scoring is not one its contest type takes', () => {
    expect(() => withScoringOfType({ contestType: ContestType.BRACKET }, GOLF, 'Contest c-9'))
      .toThrow('Contest c-9 is a BRACKET contest but stores STROKES_TO_PAR_TOTAL scoring it cannot take');
    expect(() => withScoringOfType({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, NO_SETTINGS_PICK, 'Contest template t-3'))
      .toThrow('Contest template t-3 is a PICK_EM contest but stores CORRECT_PICK scoring it cannot take');
    expect(() => withScoringOfType({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }, PICK_EM, 'Contest c-9'))
      .toThrow(/^Contest c-9 is a .* contest but stores .* scoring it cannot take$/);
    expect(() => withScoringOfType({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, SQUARES, 'Contest c-9'))
      .toThrow(/^Contest c-9 is a .* contest but stores .* scoring it cannot take$/);
    expect(() => withScoringOfType({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, NO_SETTINGS_PICK, 'Contest c-9'))
      .toThrow(/^Contest c-9 is a .* contest but stores .* scoring it cannot take$/);
  });
});

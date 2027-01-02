import { ScoringDefinition } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { describeScoring } from './contest-scoring-settings';

// The sentence members read about how picks score. What the form sends is `contest-form.test.ts`.

describe('describeScoring', () => {
  const knockout = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 } } as const;

  it('says a knockout\'s points and bonus, and that a bye counts as a win only where the API says it does', () => {
    expect(describeScoring(knockout, true))
      .toBe('A win scores 1 point in the first round, doubled each round after. A bye counts as a win. A win over a better seed adds the seed difference.');
    expect(describeScoring({ ...knockout, settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } }, false))
      .toBe('A win scores 1 point in the first round, the same in every round.');
  });

  it('lists a finish-position contest\'s points by place, winner first', () => {
    expect(describeScoring({ scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }], didNotFinishPoints: 0 } }, false))
      .toBe('Points by finishing place: 5, 3.');
  });

  it('adds nothing where the rules sentence already says how picks score', () => {
    expect(describeScoring({ scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } }, true)).toBeNull();
  });
});

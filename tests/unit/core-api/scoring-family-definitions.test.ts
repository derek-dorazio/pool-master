import { expect } from '@jest/globals';
import { compareByEnumOrder, ScoringFamilyOrder } from '@poolmaster/contract';
import { ScoringFamily, TiebreakerKind, type ScoringFamilyDefinition } from '@poolmaster/shared/domain';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';

/** The families whose definition says yes to one fact. */
function familiesWith(fact: (definition: ScoringFamilyDefinition) => boolean): ScoringFamily[] {
  return scoringFamilyDefinitions.allDefinitions().filter(fact).map((definition) => definition.code);
}

describe('the scoring family definitions, read through their reader', () => {
  it('answers one definition for every scoring family, in the families\' declared order, each with its own code and a description', () => {
    expect(scoringFamilyDefinitions.allDefinitions().map((definition) => definition.code)).toEqual(Object.values(ScoringFamily).sort(compareByEnumOrder(ScoringFamilyOrder)));
    for (const family of Object.values(ScoringFamily)) {
      const definition = scoringFamilyDefinitions.definitionOf(family);
      expect(definition.code).toBe(family);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('says only a stroke play feed states places, so a root admin corrects a golfer\'s place but never a race\'s or a bracket\'s, which is worked out from results', () => {
    expect(familiesWith((definition) => definition.feedStatesPlace)).toEqual([ScoringFamily.STROKE_PLAY]);
  });

  it('says only stroke play keeps golf round scores, so the golf round entry refuses any other event', () => {
    expect(familiesWith((definition) => definition.storesGolfRoundScores)).toEqual([ScoringFamily.STROKE_PLAY]);
  });

  it('says only finish position keeps race results, so the race result entry refuses any other event', () => {
    expect(familiesWith((definition) => definition.storesRaceResults)).toEqual([ScoringFamily.FINISH_POSITION]);
  });

  it('says stroke play supplies the winning score to par, head to head a game\'s total points, and a race no tiebreaker', () => {
    expect(Object.fromEntries(scoringFamilyDefinitions.allDefinitions().map((definition) => [definition.code, definition.tiebreakerKind]))).toEqual({
      [ScoringFamily.STROKE_PLAY]: TiebreakerKind.WINNING_SCORE_TO_PAR,
      [ScoringFamily.HEAD_TO_HEAD]: TiebreakerKind.GAME_TOTAL_POINTS,
      [ScoringFamily.FINISH_POSITION]: null,
    });
  });
});

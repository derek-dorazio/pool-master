import { expect } from '@jest/globals';
import {
  ContestBoard,
  ContestEntryMethod,
  ContestType,
  LeaderboardKind,
  contestBoardForContestType,
  entryMethodForContestType,
} from '@poolmaster/shared/domain';

/** What `answer` says of every contest type. */
function byType<Answer>(answer: (contestType: ContestType) => Answer) {
  return Object.fromEntries(Object.values(ContestType).map((contestType) => [contestType, answer(contestType)]));
}

describe('contestBoardForContestType', () => {
  it('gives every lineup contest the lineup leaderboard, each prediction contest its own board, and squares its grid', () => {
    expect(byType(contestBoardForContestType)).toEqual({
      [ContestType.TIERED]: ContestBoard.ROSTER,
      [ContestType.BUDGET_PICK]: ContestBoard.ROSTER,
      [ContestType.RANDOM_DRAW]: ContestBoard.ROSTER,
      [ContestType.CLUTCH_CARD]: ContestBoard.ROSTER,
      [ContestType.BRACKET]: ContestBoard.BRACKET,
      [ContestType.PICK_EM]: ContestBoard.PICK_EM,
      [ContestType.SURVIVOR]: ContestBoard.SURVIVOR,
      [ContestType.SQUARES]: ContestBoard.SQUARES,
    });
  });

  it('has a board for every kind of leaderboard under the same value, and one more, the squares grid', () => {
    expect(Object.values(ContestBoard)).toEqual([...Object.values(LeaderboardKind), ContestBoard.SQUARES]);
  });
});

describe('entryMethodForContestType', () => {
  it('has pick\'em and survivor entries pick a slot\'s games, a bracket entry a whole bracket, a squares entry boxes, and every other a lineup', () => {
    expect(byType(entryMethodForContestType)).toEqual({
      [ContestType.TIERED]: ContestEntryMethod.LINEUP,
      [ContestType.BUDGET_PICK]: ContestEntryMethod.LINEUP,
      [ContestType.RANDOM_DRAW]: ContestEntryMethod.LINEUP,
      [ContestType.CLUTCH_CARD]: ContestEntryMethod.LINEUP,
      [ContestType.BRACKET]: ContestEntryMethod.BRACKET,
      [ContestType.PICK_EM]: ContestEntryMethod.GAME_PICKS,
      [ContestType.SURVIVOR]: ContestEntryMethod.GAME_PICKS,
      [ContestType.SQUARES]: ContestEntryMethod.BOXES,
    });
  });
});

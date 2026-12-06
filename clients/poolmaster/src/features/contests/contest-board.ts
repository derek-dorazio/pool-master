/**
 * Which board ranks a contest's entries, by its contest type: a lineup contest's leaderboard, or a
 * bracket's, a pick'em's season board, a survivor's board or a squares grid, each its own. The one
 * switch the contest page and League Home's live tile both read (#2616).
 */
import { ContestType } from '@poolmaster/shared/domain';

export type ContestBoard = 'lineup' | 'bracket' | 'pickEm' | 'survivor' | 'squares';

export function contestBoardOf(contestType: ContestType): ContestBoard {
  switch (contestType) {
    case ContestType.BRACKET:
      return 'bracket';
    case ContestType.PICK_EM:
      return 'pickEm';
    case ContestType.SURVIVOR:
      return 'survivor';
    case ContestType.SQUARES:
      return 'squares';
    case ContestType.TIERED:
    case ContestType.BUDGET_PICK:
    case ContestType.RANDOM_DRAW:
    case ContestType.CLUTCH_CARD:
      return 'lineup';
  }
}

/**
 * What a leaderboard is: its kind, the board a read naming no event gets, and when the next event
 * it does not show yet starts. The boards themselves are computed on read and kept by
 * `LeaderboardCache` (#3114), keyed by the versions of what they are computed from.
 */
import { ContestBoard, contestBoardForContestType, type Contest, type LeaderboardKind } from '@poolmaster/shared/domain';

/** The contest's leaderboard, which its board is (`contestBoardForContestType`); none for squares, whose grid is its board. */
export function leaderboardKindOf(contest: Pick<Contest, 'contestType'>): LeaderboardKind | null {
  const board = contestBoardForContestType(contest.contestType);
  return board === ContestBoard.SQUARES ? null : board;
}

/** The shown slot of the board a read naming no event gets (#2016): the latest event whose picks are revealed. */
export const DEFAULT_BOARD = null;

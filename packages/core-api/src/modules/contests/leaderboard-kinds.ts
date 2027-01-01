/**
 * What a leaderboard is: its kind, the board a read naming no event gets, and when the next event
 * it does not show yet starts. The boards themselves are computed on read and kept by
 * `LeaderboardCache` (#3114), keyed by the versions of what they are computed from.
 */
import { ContestBoard, type Contest, type LeaderboardKind } from '@poolmaster/shared/domain';

/** The contest's leaderboard, which its board is (its type definition's `board`); none for squares, whose grid is its board. */
export function leaderboardKindOf(contest: Pick<Contest, 'typeDefinition'>): LeaderboardKind | null {
  const { board } = contest.typeDefinition;
  return board === ContestBoard.SQUARES ? null : board;
}

/** The shown slot of the board a read naming no event gets (#2016): the latest event whose picks are revealed. */
export const DEFAULT_BOARD = null;

/**
 * What a leaderboard is: its kind, the board a read naming no event gets, and when the next event
 * it does not show yet starts. The boards themselves are computed on read and kept by
 * `LeaderboardCache` (#3114), keyed by the versions of what they are computed from.
 */
import { ContestType, type Contest } from '@poolmaster/shared/domain';

/** Which leaderboard a board is: each contest has one, by how its entries pick. */
export const LeaderboardKind = {
  /** A lineup of participants, scored by their results: golf, racing, knockout. */
  ROSTER: 'ROSTER',
  BRACKET: 'BRACKET',
  PICK_EM: 'PICK_EM',
  SURVIVOR: 'SURVIVOR',
} as const;
export type LeaderboardKind = (typeof LeaderboardKind)[keyof typeof LeaderboardKind];

/** The contest's leaderboard; none for squares, whose grid is its board. */
export function leaderboardKindOf(contest: Pick<Contest, 'contestType'>): LeaderboardKind | null {
  switch (contest.contestType) {
    case ContestType.TIERED:
    case ContestType.BUDGET_PICK:
    case ContestType.RANDOM_DRAW:
    case ContestType.CLUTCH_CARD:
      return LeaderboardKind.ROSTER;
    case ContestType.BRACKET:
      return LeaderboardKind.BRACKET;
    case ContestType.PICK_EM:
      return LeaderboardKind.PICK_EM;
    case ContestType.SURVIVOR:
      return LeaderboardKind.SURVIVOR;
    case ContestType.SQUARES:
      return null;
  }
}

/**
 * The first of `starts` after `now`: when a pick'em or survivor board may reveal picks it does not
 * show yet, and must be computed again. The board passes its events' and weeks' starts and locks,
 * and the kickoffs of the games it read. Null when nothing is still to start.
 */
export function nextStartAfter(now: Date, starts: readonly (Date | null)[]): Date | null {
  return starts.reduce<Date | null>((soonest, start) => (start !== null && start > now && (soonest === null || start < soonest) ? start : soonest), null);
}

/** The shown slot of the board a read naming no event gets (#2016): the latest event whose picks are revealed. */
export const DEFAULT_BOARD = null;

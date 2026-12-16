/**
 * A league runs one contest per format on the same slots (#3460, Derek 12-16): a second contest of
 * the same contest type covering exactly the same Season slots, and for a contest built on one Game
 * the same Game, is refused; a commissioner who wants two runs the second in another league. The
 * one rule for "the league already has this contest" (#2693): Create contest refuses by it under
 * the league's row lock, an offering names the contest it finds, and an event page's Start shows
 * View for it. A contest covers exactly its slots, whatever event they sit in, so a whole-playoff
 * contest is not one on the Super Bowl, and pick'em's week 2 is not its week 1.
 */
import type { ContestType } from '@poolmaster/contract';
import type { Contest } from './types';

/** The contest a league would make, or an offering it could make: its type, slots and Game. */
export interface ContestLikeTarget {
  contestType: ContestType;
  seasonSlotIds: readonly string[];
  /**
   * The Game a contest built on one Game is made on (squares). Absent for an offering, which
   * names no Game, and then a contest on any Game of the slots is the one running.
   */
  sportEventRoundMatchGameId?: string;
}

/** Whether two lists hold the same slots, whatever their order. */
function sameSlots(left: readonly string[], right: readonly string[]): boolean {
  const slots = new Set(left);
  return slots.size === new Set(right).size && right.every((id) => slots.has(id));
}

/**
 * The first of `contests` that is `target` already running: the same contest type on exactly the
 * same Season slots, on the same Game when the target names one. Null when none is. The caller
 * passes the league's unfinished contests, leaving out a contest that is the target itself.
 */
export function alreadyRunningContest<C extends Pick<Contest, 'contestType' | 'coveredSeasonSlotIds' | 'squaresGame'>>(
  contests: readonly C[],
  target: ContestLikeTarget,
): C | null {
  return contests.find((contest) => contest.contestType === target.contestType
    && sameSlots(contest.coveredSeasonSlotIds, target.seasonSlotIds)
    && (target.sportEventRoundMatchGameId === undefined || contest.squaresGame?.sportEventRoundMatchGameId === target.sportEventRoundMatchGameId)) ?? null;
}

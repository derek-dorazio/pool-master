/**
 * A set of Season slots, the unit a league "has a contest on" (#2693): a contest covers exactly
 * its slots, whatever event they sit in, so a whole-playoff contest is not one on the Super Bowl.
 * One rule, read by the commissioner notices (C2 skips a league with a contest on the set) and by
 * an offering's existing contest (Start shows View, not Set up).
 */
import { createHash } from 'node:crypto';
import type { Contest, ContestType } from '@poolmaster/shared/domain';

/** A slot set as a map key in memory: the same for any order of the same slots, never stored or parsed. */
export function slotSetKey(seasonSlotIds: readonly string[]): string {
  return createHash('sha256').update([...seasonSlotIds].sort().join(',')).digest('hex');
}

/** The first of `contests` of `contestType` covering exactly `seasonSlotIds`, or null. */
export function contestOnSlotSet<C extends Pick<Contest, 'contestType' | 'coveredSeasonSlotIds'>>(
  contests: readonly C[],
  contestType: ContestType,
  seasonSlotIds: readonly string[],
): C | null {
  const key = slotSetKey(seasonSlotIds);
  return contests.find((contest) => contest.contestType === contestType && slotSetKey(contest.coveredSeasonSlotIds) === key) ?? null;
}

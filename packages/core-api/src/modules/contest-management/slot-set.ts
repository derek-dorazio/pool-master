/**
 * A set of Season slots, the unit a league "has a contest on" (#2693): a contest covers exactly
 * its slots, whatever event they sit in, so a whole-playoff contest is not one on the Super Bowl.
 * The commissioner notices group offerings and contests by it (C2 skips a league with a contest
 * on the set). What a league already runs on a contest's slots is `contestsRunningOnSlots` (#3460, #3468).
 */
import { createHash } from 'node:crypto';

/** A slot set as a map key in memory: the same for any order of the same slots, never stored or parsed. */
export function slotSetKey(seasonSlotIds: readonly string[]): string {
  return createHash('sha256').update([...seasonSlotIds].sort().join(',')).digest('hex');
}


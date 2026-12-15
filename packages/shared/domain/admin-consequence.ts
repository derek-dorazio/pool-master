/**
 * What a root admin action will do, answered by the API before the admin confirms it
 * (`rules/service-rules.md` §4 *A root admin action answers its consequence before it is taken*).
 * One union per action family, discriminated by the code the family's action already sends, each
 * branch built from the shared parts here. A family's service works its union out in one function
 * that both the read offering the action and the action itself call.
 */

import type { SeasonSlotStatus, SportEventStatus } from '@poolmaster/contract';

/**
 * Shared part: the contests an action reaches and the leagues they are in. Counts only: the
 * contests' names stay on the screens that list them.
 */
export interface ContestReach {
  contests: number;
  leagues: number;
}

/** No contest reached. */
export const NO_CONTEST_REACH: ContestReach = { contests: 0, leagues: 0 };

/** Shared part of every consequence: whether the admin can take the action back. */
export interface ConsequenceBase {
  undoable: boolean;
}

/**
 * Shared part of the consequences of an action on an event's slot: the status the event takes
 * with it, since an event follows its slots. Null when the event stays where it is.
 */
export interface EventFollowsConsequence {
  eventBecomes: SportEventStatus | null;
}

/**
 * Shared part of the consequences of an action that finishes a slot (18.A): the contests the slot
 * settles for, and those of them it is the last unfinished slot of, which go Final with it and
 * whose leagues are emailed the results.
 */
export interface SlotFinishReach {
  settles: ContestReach;
  finishes: ContestReach;
}

/** A root admin starts a slot by hand. */
export interface SlotStartConsequence extends ConsequenceBase, EventFollowsConsequence {
  toStatus: typeof SeasonSlotStatus.IN_PROGRESS;
  /**
   * Whether the slot's posted start and locks move to now: a test slot still to start, which has
   * no feed. A real slot's contests lock at the feed's starts, whatever its status.
   */
  startsNow: boolean;
  /** The open contests the start locks and takes live, whose leagues are emailed; none unless `startsNow`. */
  goesLive: ContestReach;
}

/** A root admin completes a slot by hand: its contests settle on its results as they stand. */
export interface SlotCompleteConsequence extends ConsequenceBase, EventFollowsConsequence, SlotFinishReach {
  toStatus: typeof SeasonSlotStatus.COMPLETED;
  /** Whether the slot's play is complete by its scoring family's own rule (`isSlotPlayComplete`). */
  resultsFinal: boolean;
  /** The Matches played in the slot. */
  matches: number;
  /** Those of them not decided yet. */
  matchesNotDecided: number;
}

/** A root admin cancels a slot by hand: it counts for nothing in the contests covering it. */
export interface SlotCancelConsequence extends ConsequenceBase, EventFollowsConsequence, SlotFinishReach {
  toStatus: typeof SeasonSlotStatus.CANCELLED;
}

/**
 * The slot status move family: one branch per status a root admin may set a slot to
 * (`AdminSlotStatusTarget` in `slot-status.ts`; `SlotStatusService` fails to compile on a target with no branch).
 */
export type SlotStatusMoveConsequence = SlotStartConsequence | SlotCompleteConsequence | SlotCancelConsequence;

/**
 * Re-settle of a slot (18.B), a family of one action: the contests it settles again, and those
 * it leaves standing because their league closed the championship year. Counted by the filter the
 * Re-settle's job lists its contests by, so what the admin is told is what the job then reaches.
 */
export interface SlotResettleConsequence extends ConsequenceBase {
  /** The contests settled again, whose leagues' commissioners are told "Results corrected" when a result changes. */
  resettles: ContestReach;
  /** Those covering the slot whose league closed the championship year: their results stand. */
  standsYearClosed: ContestReach;
}

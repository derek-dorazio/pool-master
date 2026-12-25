/**
 * What a root admin action will do, answered by the API before the admin confirms it
 * (`rules/service-rules.md` §4 *A root admin action answers its consequence before it is taken*).
 * One union per action family, discriminated by the code the family's action already sends, each
 * branch built from the shared parts here. A family's service works its union out in one function
 * that both the read offering the action and the action itself call.
 */

import type { AdminOverrideRemoval, ProviderCode, ProviderSyncFindingAction, SeasonSlotStatus, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/contract';
import type { AdminOverrideStoredValue } from './admin-overrides';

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

/** Shared part of finishing a slot by hand (#3505). */
export interface SlotEventToComeConsequence {
  /**
   * Whether an event may still be made for the slot (#3505): false once an event plays it; for a
   * slot no event plays, true until its Season's schedule is stated complete
   * (`isSeasonScheduleComplete`). A finished slot takes no event, so a later one the feed lists for
   * it is not played and raises EVENT_LISTED_FOR_FINISHED_SLOT.
   */
  eventMayStillBeMade: boolean;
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
export interface SlotCompleteConsequence extends ConsequenceBase, EventFollowsConsequence, SlotFinishReach, SlotEventToComeConsequence {
  toStatus: typeof SeasonSlotStatus.COMPLETED;
  /** Whether the slot's play is complete by its scoring family's own rule (`isSlotPlayComplete`). */
  resultsFinal: boolean;
  /** The Matches played in the slot. */
  matches: number;
  /** Those of them not decided yet. */
  matchesNotDecided: number;
}

/** A root admin cancels a slot by hand: it counts for nothing in the contests covering it. */
export interface SlotCancelConsequence extends ConsequenceBase, EventFollowsConsequence, SlotFinishReach, SlotEventToComeConsequence {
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

/**
 * A root admin's release of a draft event for contests (#431), a family of one action: the status
 * it lands at, the slots it serves and those already started that it does not (#2049), and what
 * it locks for good. It reaches no contest: none can be made on a draft.
 */
export interface EventReleaseConsequence extends ConsequenceBase, EventFollowsConsequence {
  /** The status it lands at: SCHEDULED, or where its slots put it once its status refresh runs. Never null: a release always moves it. */
  eventBecomes: SportEventStatus;
  /** Its slots still to start, which commissioners can make contests on. */
  slotsToStart: number;
  /** Its slots already started by the one rule (`hasSeasonSlotStarted`): a late release serves none of them. */
  slotsStarted: number;
  /** Whether its tiers and prices lock with it (`isTierSetEditable`): an event with a tier-set slot. */
  locksTiers: boolean;
  /** Whether its seeds lock with it (`areEventSeedsLocked`): an event that plays matches. */
  locksSeeds: boolean;
}

/**
 * A root admin's move of one field row's status by hand (#3300): withdrawing it, returning it to
 * the field, or marking it eliminated or disqualified, a family discriminated by the status it moves
 * to. Its result is what the event's contests' boards are computed from, so the move shows on the
 * boards of every contest on the event that has one, counted by the filter that lists them.
 */
export interface FieldRowStatusConsequence extends ConsequenceBase {
  /** The status the row moves to: one its status may move to (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES`). */
  toStatus: SportEventParticipantStatus;
  /** The contests on the event whose next board shows the row's new status: the live and final ones covering it. */
  boardsShowingIt: ContestReach;
}

/**
 * Shared part of an action that changes a result its slot has already settled contests on (#3060,
 * #3346): the slot is settled again by itself, by its automatic Re-settle, due once the
 * correction's quiet window after the change has passed (`QueuedResettle.dueAt` says when). It reaches the contests a Re-settle of the slot counts by the filter its
 * job lists them by (`SlotResettleConsequence`), and like every automatic Re-settle it emails the
 * root admins how it ended, and a contest's commissioners "Results corrected" where its results
 * change.
 */
export interface AutomaticResettle extends Pick<SlotResettleConsequence, 'resettles' | 'standsYearClosed'> {
  /** The settled Season slot the change is in. */
  seasonSlotId: string;
}

/**
 * The automatic Re-settle an action left waiting (#3346): the slot's one queued Re-settle job, a
 * correction's own or one it joined, and when it is due.
 */
export interface QueuedResettle {
  seasonSlotId: string;
  dueAt: Date;
}

/**
 * What removing an override does, by how the feed's value comes back (#3502): the one answer the
 * read offers Remove with and the removal takes. The automatic Re-settle is the one the change
 * follows with: at once for a cleared fill and a written feed value, and for a synced correction
 * once the feed's sync writes its value, and for a correction left to the feed's next write once
 * that write comes.
 */
export type AdminOverrideRemovalConsequence =
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    removal: typeof AdminOverrideRemoval.CLEARS_VALUE;
    /** How many contests run on what the cleared value sets (a week's poll: the contests on its event, whose ranked slate it takes away, #3898); null for a value no contest is played on before it is settled. */
    contestCount: number | null;
    automaticResettle: AutomaticResettle | null;
  }
  /** A calculated value (a tier, a price, #3287): the calculation runs again for the row in the removal. */
  | { action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE; removal: typeof AdminOverrideRemoval.RECALCULATES; automaticResettle: AutomaticResettle | null }
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    removal: typeof AdminOverrideRemoval.SYNCS_FEED;
    /** What the feed last said against the correction; null where no sync has held a value out. */
    feedValue: AdminOverrideStoredValue | null;
    automaticResettle: AutomaticResettle | null;
  }
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    removal: typeof AdminOverrideRemoval.WRITES_HELD_FEED_VALUE;
    /** The feed's value the correction held out, written as the feed's. */
    feedValue: AdminOverrideStoredValue;
    /** When the feed sent it. */
    feedValueAt: Date;
    /** The provider the event's sync of the fact reads: whose value it is. */
    providerCode: ProviderCode;
    automaticResettle: AutomaticResettle | null;
  }
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    removal: typeof AdminOverrideRemoval.FEEDS_NEXT_WRITE;
    automaticResettle: AutomaticResettle | null;
  }
  | {
    action: typeof ProviderSyncFindingAction.REMOVE_OVERRIDE;
    removal: typeof AdminOverrideRemoval.WRITES_UNSTATED_VALUE;
    /** The fact's unstated value, written now: what the row holds while no feed and no admin has said otherwise (#3510). */
    valueBecomes: AdminOverrideStoredValue;
    /** Whether the feed's sync of the event is queued too, as the event can still be synced. */
    syncQueued: boolean;
    automaticResettle: AutomaticResettle | null;
  };

/**
 * What an action on a root admin override does (#3281, #3346), by the action's own code: a family
 * of the override's four actions, the same for every fact. Values are in the fact's stored form.
 * An action that changes the value names the automatic Re-settle that follows, or null where no
 * settled contest is left behind.
 */
export type AdminOverrideConsequence =
  | AdminOverrideRemovalConsequence
  | { action: typeof ProviderSyncFindingAction.KEEP_OVERRIDE; keptAgainst: AdminOverrideStoredValue }
  | { action: typeof ProviderSyncFindingAction.PUT_VALUE_BACK; valueBecomes: AdminOverrideStoredValue; replaces: AdminOverrideStoredValue | null; automaticResettle: AutomaticResettle | null }
  | { action: typeof ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL };

/**
 * A root admin's lock move (#3080): setting a Season slot's or Game's lock by hand, or clearing one
 * set by hand. Every lock the rule moves with it (a Game's lock moves its slot's) closes contests at
 * another time, and each is emailed so (the lock-moved notice, #3440). A lock moved by hand can be
 * moved again or cleared until it passes, so it carries no `undoable`.
 */
export interface AdminLockConsequence {
  /** The open and live contests whose entries or picks close at another time, by the lock-moved notice's own rule. */
  toldOfMove: ContestReach;
}

/**
 * What naming another lock profile for a sport league does (#3080): its unfinished events whose
 * locks the new profile moves, worked out again by job, and of their locks those a root admin set
 * by hand that give way to an earlier lock from a fed start (the one lock rule, `nextLock`).
 */
export interface LockProfileChangeConsequence {
  /** The league's events, not yet completed or cancelled, with a slot or Game lock the new profile moves. */
  events: number;
  /** Of their locks, those set by hand that the new profile's earlier start lock takes over. */
  adminLocksMovedEarlier: number;
}

/** Internal types for the ContestEntryPick module. */

import type { BackgroundJobRequest, ContestEntryStatus } from '@poolmaster/shared/domain';

import type { RosterPickPool, LockedEntryPick, PickedFieldRowFacts } from '@poolmaster/shared/db';

/** What one pick change writes: a pick to remove, a pick to add, or both, as a swap does. */
export interface EntryPickWrite {
  removePickId: string | null;
  /** The pick to add; `participantId` is its canonical participant, so the lineup the write leaves is known without a read. */
  add: { sportEventParticipantId: string; participantId: string; lineupSlot: number } | null;
}

/** An entry's lineup and status in one event, as read under the entry's lock (#1300). */
export interface LockedEntryEvent {
  /** Its picks in the event, oldest first. */
  picks: readonly LockedEntryPick[];
  status: ContestEntryStatus;
}

/**
 * Under the entry's lock, after any pick write: the status to give the entry in the event, or
 * null to leave it as it is (#1300). It may throw to refuse; nothing is written then.
 */
export type EntryEventSettle<State extends LockedEntryEvent = LockedEntryEvent> = (state: State) => ContestEntryStatus | null;

/**
 * One roster pick change on one entry in one event (#1259). `decide` is handed the entry's
 * picks as they stand once the entry is locked, oldest first, and answers with the write, or
 * null when there is nothing to do. `settle` then sees the lineup the write left and the
 * entry's status under the same lock, so a submit that committed while this change waited is
 * judged too (#1300). Either may throw to refuse the change; nothing is written then. `decide`
 * may read before it answers (a pick change reads the held picks' tier and price, #3973): what it
 * reads then is read under the entry's lock, so it sees every pick committed before it.
 */
export interface EntryPickChangeInput {
  entryId: string;
  /** Which table holds the entry's picks (`rosterPickPoolOf`, #3075): what is read and written. */
  pool: RosterPickPool;
  sportEventId: string;
  /** The Season the event is in: whose team list a whole-Season contest's pick is of. */
  sportLeagueSeasonId: string;
  /** The covered slot whose entry row holds the entry's status (`entrySlotOfCoveredSlot`, #2016). */
  contestSeasonSlotId: string;
  /** When a status `settle` sets is stamped. */
  at: Date;
  decide: (picks: readonly LockedEntryPick[]) => EntryPickWrite | null | Promise<EntryPickWrite | null>;
  settle: EntryEventSettle<LockedEntryEvent & { picksChanged: boolean }>;
  /**
   * The follow-ups of the status move `settle` may make (#1969), collected from the domain event
   * map before the write: written in its transaction only if the status moves.
   */
  jobs?: readonly BackgroundJobRequest[];
}

/** Settling one entry's status in one event under its lock, with no pick write: a submit (#1300). */
export interface EntryEventSettleInput {
  entryId: string;
  /** Which table holds the entry's picks (`rosterPickPoolOf`, #3075). */
  pool: RosterPickPool;
  sportEventId: string;
  /** The covered slot whose entry row holds the entry's status (`entrySlotOfCoveredSlot`, #2016). */
  contestSeasonSlotId: string;
  /**
   * The event's field as the caller has read it, which the picks are joined with: a row it does not
   * hold is asked of its owner, so `[]` says only that the caller has read none.
   */
  field: readonly PickedFieldRowFacts[];
  at: Date;
  settle: EntryEventSettle;
  /**
   * The follow-ups of the status move `settle` may make (#1969), collected from the domain event
   * map before the write: written in its transaction only if the status moves.
   */
  jobs?: readonly BackgroundJobRequest[];
}

/** What a locked change left: whether picks were written, and the entry's status in the event. */
export interface EntryChangeResult {
  picksChanged: boolean;
  status: ContestEntryStatus;
  /** When the event was submitted; null unless `status` is SUBMITTED. */
  submittedAt: Date | null;
  /** Whether `settle` changed the status. */
  statusChanged: boolean;
}

/**
 * A dealt random draw (#601), as the one transaction that records it takes it: the draw's
 * audit record, and what each entry was dealt, in deal order.
 */
export interface ContestDrawRecordInput {
  contestId: string;
  seed: string;
  fieldOrder: readonly string[];
  entryOrder: readonly string[];
  drawnByUserId: string | null;
  /** What the draw dealt (#2971): `fieldOrder` and every dealt id are this pool's ids. */
  pool: RosterPickPool;
  /**
   * The covered slot whose receipts the next receipts sweep sends (#1171, #2014): the first, in play
   * order, of the event the draw is made on (`firstCoveredSlotOfEvent`), which is the one event a
   * field draw deals, or the first event of a contest covering a whole Season.
   */
  receiptsContestSeasonSlotId: string | null;
  entries: ReadonlyArray<{ entryId: string; dealtIds: readonly string[] }>;
  /** The follow-ups of every entry submitted by the draw (#1969), written in the draw's transaction. */
  jobs?: readonly BackgroundJobRequest[];
}

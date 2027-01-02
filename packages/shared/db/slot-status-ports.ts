/**
 * The port for Season slot status (#2013): where each slot stands, and its one guarded write. What
 * the event that plays a slot has done in it is the events owner's (`SlotPlayReader`).
 */
import type { BackgroundJobRequest, SeasonScheduleState, SeasonSlotStatus, SeasonSlotStatusMove } from '../domain';

/** Where one Season slot stands. */
export interface SeasonSlotState {
  /** The Season slot (`SportLeagueSeasonCompetitionSlot`), whose status this is. */
  seasonSlotId: string;
  /** The slot's Season, which its contests' slot rows are found by with it. */
  sportLeagueSeasonId: string;
  /** The Season competition the slot is in (#2158). */
  seasonCompetitionId: string;
  /** The Season slot's sport league. */
  sportLeagueId: string;
  status: SeasonSlotStatus;
  /** A test slot (#2096). */
  isTestData: boolean;
}

/** One slot of an event with its status, and none of the play in it. */
export interface EventSlotState extends SeasonSlotState {
  /** The event that plays the slot. */
  sportEventId: string;
}

/** A Season slot as a root admin's move from its Season reads it (#2644). */
export interface SeasonSlotStatusState extends SeasonSlotState {
  /** Its Season's schedule state (#2644, `isSeasonScheduleComplete`): whether an event may still be made for a slot none plays (#3505). */
  seasonScheduleState: SeasonScheduleState | null;
}

/** A Season slot as its settle job reads it (#4553). */
export interface SeasonSlotSettleState {
  status: SeasonSlotStatus;
  /** The revision its results must be settled at (`slotsDueOf`). */
  resultsRevision: number;
}

/** A root admin who set a slot's status by hand (#2013), and when. */
export interface SlotStatusSetBy {
  userId: string;
  at: Date;
}

/**
 * A declared move of a Season slot's status, with what rides along with it: when it moved, which a
 * move to COMPLETED or CANCELLED resolves the slot's SLOT_NOT_SETTLED finding at (#3301).
 */
export type SeasonSlotStatusMoveWrite = SeasonSlotStatusMove & { movedAt: Date; setBy?: SlotStatusSetBy; startsNow?: Date };

/** One slot of one event, named by its Season slot. */
export interface EventSlotKey {
  sportEventId: string;
  seasonSlotId: string;
}

export interface SlotStatusRepository {
  /**
   * These Season slots as they stand, in one read however many; none for no slots. Called by: the
   * slot status refresh (`SlotStatusService`), for the slots the events owner says its events play.
   * Don't use for: slots named with the event that plays them (`findSlots`, `findEventSlots`).
   */
  findStates(seasonSlotIds: readonly string[]): Promise<SeasonSlotState[]>;
  /**
   * Every slot of one event as it stands, in the order the event was given them; empty for an event
   * that covers no slot. Called by: a root admin's move of one of its slots
   * (`AdminSlotStatusService`), whose event takes the status all its slots then give it.
   * Don't use for: slots the caller can name (`findSlots`), or the play in them (`SlotPlayReader`).
   */
  findEventSlots(sportEventId: string): Promise<EventSlotState[]>;
  /**
   * These slots of these events, in one read however many: what a settle job, a Re-settle and a
   * change to settled results read of the slots they name. A slot its event does not cover is left
   * out; none for no slots.
   * Don't use for: whether a slot's play still completes it (`SlotPlayReader.findOfSlot`), every
   * slot of an event (`findEventSlots`), or a slot no event plays (`findSeasonSlot`, `findStatus`).
   */
  findSlots(slots: readonly EventSlotKey[]): Promise<EventSlotState[]>;
  /**
   * One Season slot by its own id (#2644), with its Season's schedule state, whether or not an event
   * plays it; null for no such slot. Called by: a root admin's move from its Season
   * (`AdminSlotStatusService`).
   * Don't use for: its status alone (`findStatus`), or the event that plays it
   * (`SlotPlayReader.findEventIdOnSlot`).
   */
  findSeasonSlot(seasonSlotId: string): Promise<SeasonSlotStatusState | null>;
  /**
   * One Season slot as its settle job reads it (#4553): its status and the revision its results
   * must be settled at; null for no such slot. Called by: the slot's settle job
   * (`EventLifecycleService`), at its list and its close, whether or not an event plays the slot.
   * Don't use for: anything else of the slot (`findSeasonSlot`).
   */
  findSettleState(seasonSlotId: string): Promise<SeasonSlotSettleState | null>;
  /**
   * Raises each of these slots' results revision by one, stamped `at` (#4553): the one writer of
   * `resultsRevision`, in one statement however many slots; nothing for no slots. It runs in the
   * caller's unit of work, so it commits with the corrected value that caused it. Called by: the
   * raise of a settled slot's correction finding (`ProviderSyncFindingService`), and a root
   * admin's Re-settle (`SlotResettleService`). Nothing else raises a revision.
   */
  raiseResultsRevision(seasonSlotIds: readonly string[], at: Date): Promise<void>;
  /**
   * The one move of a Season slot's status the services make (#3160): a declared move of
   * `SEASON_SLOT_STATUS_MOVES`, with the jobs that follow it, only while the slot is still in one of
   * the move's `from` statuses; answers whether it moved. A root admin's move records `setBy`; a
   * move its Matches made clears whoever set it last. With `startsNow`, a test slot a root admin
   * starts begins then (#3078): its posted start still ahead of it moves to it with the status; its
   * Games' kickoffs are the events owner's (`SlotPlayWriter.startPlayNow`), and a real slot's starts
   * are the feed's and never move here. A move to COMPLETED or CANCELLED resolves the slot's open
   * SLOT_NOT_SETTLED finding in the caller's unit of work (#3301).
   */
  moveStatus(seasonSlotId: string, move: SeasonSlotStatusMoveWrite, jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
  /**
   * A real Season slot still SCHEDULED that no event plays and no contest covers (26.4c), with
   * what its cancellation names; null for any other. One read. Called by: `SlotStatusService`.
   */
  findUnplayedCandidate(seasonSlotId: string): Promise<UnplayedSlotCandidate | null>;
  /**
   * Cancels the slot, only while it is still such a slot; answers whether it moved. A move the feed
   * made, so it clears whoever set the status last. Its competition follows in the caller's unit
   * of work (#3111).
   */
  cancelUnplayed(seasonSlotId: string, cancelledAt: Date): Promise<boolean>;
}

/** A Season slot the feed may cancel as unplayed (26.4c): its league and its competition. */
export interface UnplayedSlotCandidate {
  seasonSlotId: string;
  sportLeagueId: string;
  seasonCompetitionId: string;
}

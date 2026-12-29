/**
 * The port for Season slot status (#2013): what the slot status refresh reads of each slot of an
 * event and its Matches, and its one guarded write.
 */
import type { BackgroundJobRequest, MatchStatus, SeasonScheduleState, SeasonSlotStatus, SeasonSlotStatusMove } from '../domain';

/** One slot of an event with its status, and none of the play in it. */
export interface EventSlotState {
  /** The event that plays the slot. */
  sportEventId: string;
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
  /** The provider's feed called the slot's play final. */
  feedFinal: boolean;
}

/** One slot of an event as its status is computed from it. */
export interface SlotStatusState extends EventSlotState {
  /** The status of each Match played in the slot. */
  matchStatuses: MatchStatus[];
}

/** A Season slot as a root admin's move from its Season reads it (#2644): no Matches, as no event need play it. */
export interface SeasonSlotStatusState {
  seasonSlotId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  seasonCompetitionId: string;
  status: SeasonSlotStatus;
  isTestData: boolean;
  /** The event that plays it; null while none does. */
  sportEventId: string | null;
  /** Its Season's schedule state (#2644, `isSeasonScheduleComplete`): whether an event may still be made for a slot none plays (#3505). */
  seasonScheduleState: SeasonScheduleState | null;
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
   * Every slot of the events with its Matches' statuses, each naming its event, in one read however
   * many events; empty for events that cover no slot, and for no events. For a caller that weighs
   * the events' slots together, as an event's own status is.
   * Don't use for: slots the caller can name (`findSlots`), or an event's slots as they stand, with
   * no Match weighed (`findEventSlots`).
   */
  findBySportEvents(sportEventIds: readonly string[]): Promise<SlotStatusState[]>;
  /**
   * Every slot of one event as it stands, with none of the play in it; empty for an event that
   * covers no slot. Called by: a root admin's move of one of its slots (`AdminSlotStatusService`),
   * whose event takes the status all its slots then give it.
   * Don't use for: working out a slot's status, which needs its Matches (`findBySportEvents`), or
   * slots the caller can name (`findSlots`).
   */
  findEventSlots(sportEventId: string): Promise<EventSlotState[]>;
  /**
   * The status of each Match played in one slot of one event; empty when it has none, or the event
   * does not cover it. Called by: what completing the slot by hand will do
   * (`AdminSlotStatusService`), for a slot it has read already.
   * Don't use for: the slot itself with them (`findSlotWithMatchStatuses`).
   */
  findMatchStatuses(slot: EventSlotKey): Promise<MatchStatus[]>;
  /**
   * These slots of these events, in one read however many: what a settle job, a Re-settle and a
   * change to settled results read of the slots they name. A slot its event does not cover is left
   * out; none for no slots.
   * Don't use for: whether a slot's play still completes it (`findSlotWithMatchStatuses`), every
   * slot of an event (`findBySportEvents`), or a slot no event plays (`findSeasonSlot`).
   */
  findSlots(slots: readonly EventSlotKey[]): Promise<EventSlotState[]>;
  /**
   * One slot of one event with its Matches' statuses: what the Re-settle job weighs whether a
   * completed slot is being played again on. Null when the event does not cover it.
   * Don't use for: a slot's status alone (`findSlots`), or the Matches of a slot already read
   * (`findMatchStatuses`).
   */
  findSlotWithMatchStatuses(slot: EventSlotKey): Promise<SlotStatusState | null>;
  /**
   * One Season slot by its own id (#2644), as a root admin's move from its Season and the settle job
   * of a slot no event plays read it: its league, Season, status, whether it is a test slot, and the
   * event that plays it, null when none does. Null for no such slot. One read.
   */
  findSeasonSlot(seasonSlotId: string): Promise<SeasonSlotStatusState | null>;
  /**
   * The one move of a Season slot's status the services make (#3160): a declared move of
   * `SEASON_SLOT_STATUS_MOVES`, with the jobs that follow it, only while the slot is still in one of
   * the move's `from` statuses; answers whether it moved. A root admin's move records `setBy`; a
   * move its Matches made clears whoever set it last. With `startsNow`, a test slot a root admin
   * starts begins then (#3078): its posted start and its Games' kickoffs still ahead of it move to
   * it, in the same write; a real slot's starts are the feed's and never move here. A move to
   * COMPLETED or CANCELLED resolves the slot's open SLOT_NOT_SETTLED finding in the same write (#3301).
   */
  moveStatus(seasonSlotId: string, move: SeasonSlotStatusMoveWrite, jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
  /**
   * A real Season slot still SCHEDULED that no event plays and no contest covers (26.4c), with
   * what its cancellation names; null for any other. One read.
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

/**
 * What an event has played in the Season slots it covers (#3994): the events owner's facts that the
 * sport catalog's slots, Season competitions and bracket seats are read beside. Each names the slot
 * by its id; the slot's own facts are the sport catalog's.
 */
import type { FinalSlotMatch, MatchStatus } from '../domain';
import type { EventSlotKey } from './slot-status-ports';

/** What an event has played in one of its slots. */
export interface SlotPlay {
  /** The status of each Match played in the slot; none before it has any. */
  matchStatuses: MatchStatus[];
  /** The provider's feed called the slot's play final. */
  feedFinal: boolean;
}

/** The same, naming the slot and the event that plays it. */
export interface EventSlotPlay extends EventSlotKey, SlotPlay {}

/** One round of an event and the Season slot it is played in. */
export interface EventSlotRound extends EventSlotKey {
  roundNumber: number;
}

/** What was played in a FINAL slot: the event that plays it, and its Matches' sides with their outcomes. */
export interface FinalSlotPlay {
  sportEventId: string;
  matches: FinalSlotMatch[];
}

/** A stored match of a Season slot whose two sides are set, by their teams' participants, in side order. */
export interface PairedMatch {
  seasonSlotId: string;
  participantIds: readonly [string, string];
}

/** The event that plays a Season slot, and whether a Game of it with a kickoff dates the slot. */
export interface DatedSlot {
  sportEventId: string;
  datedByGames: boolean;
}

/** The event that plays a Season slot, and whether it is still a draft. */
export interface EventOnSlot {
  id: string;
  isDraft: boolean;
}

/**
 * A play-in match's new advance columns on the event's stored bracket (10h.2f.2): where its winner
 * and loser go now, by the stored match ids; each null where its link is gone.
 */
export interface PlayInMatchAdvances {
  sportEventRoundMatchId: string;
  advancesToMatchId: string | null;
  advancesToSideNumber: number | null;
  loserAdvancesToMatchId: string | null;
  loserAdvancesToSideNumber: number | null;
}

export interface SlotPlayReader {
  /**
   * Each of these events' rounds with the Season slot it is played in, in round order, in one read
   * however many events. Called by: `EventBracketSeatsReader`, whose seats are the slots'.
   * Don't use for: a round's settings (`SportEventRoundRepository`), or its matches (`EventGamesReader`).
   */
  findRounds(sportEventIds: readonly string[]): Promise<EventSlotRound[]>;
  /**
   * Every stored match of an event on one of these Season slots (of the one Season) with both sides
   * set, by its teams. One read; none for no slots. Called by: `SeasonSlotSeatsReader`, placing a
   * feed's game that names no round.
   * Don't use for: the pairs the seats name before a match is stored (`BracketSeatRepository.findSeatedPairs`).
   */
  findPairedMatches(sportLeagueSeasonId: string, seasonSlotIds: readonly string[]): Promise<PairedMatch[]>;
  /**
   * The event that plays a Season slot and whether it is a draft, or null while none does. Called by:
   * `SeasonSlotSeatsReader`, whose seats a root admin sets only until it is released.
   * Don't use for: whether any event plays it (`findEventIdOnSlot`).
   */
  findEventOnSlot(seasonSlotId: string): Promise<EventOnSlot | null>;
  /**
   * What each of these events has played in each of its slots, in the order the event was given
   * them, in one read however many events; empty for events that cover no slot, and for no events.
   * Called by: the slot status refresh (`SlotStatusService`), which works each slot's status out.
   * Don't use for: one slot (`findOfSlot`), or where a slot stands (`SlotStatusRepository`).
   */
  findOfEvents(sportEventIds: readonly string[]): Promise<EventSlotPlay[]>;
  /**
   * What one event has played in one of its slots; null when the event does not cover it. Called by:
   * what completing the slot by hand will do (`AdminSlotStatusService`), and whether a completed
   * slot is being played again (`SlotResettleService`).
   * Don't use for: every slot of an event (`findOfEvents`), or a slot's status (`SlotStatusRepository.findSlots`).
   */
  findOfSlot(slot: EventSlotKey): Promise<SlotPlay | null>;
  /**
   * The event that plays a Season slot, or null while none does. Called by: a root admin's move of
   * a slot from its Season (`AdminSlotStatusService`), which an event's slot refuses.
   * Don't use for: the event's name or start (`ChampionshipEventReader`).
   */
  findEventIdOnSlot(seasonSlotId: string): Promise<string | null>;
  /**
   * The event that plays each of these Season slots, by the slot's id; a free slot is not in the
   * answer. One read however many. Called by: `SeasonSlotEventsReader`, whose slots a contest covers.
   * Don't use for: one slot (`findEventIdOnSlot`).
   */
  findEventIdsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The same, with whether the event has placed a Game with a kickoff in the slot (#2689): its
   * dates then follow its Games. One read however many, and its games. Called by: `SyncSlotsReader`.
   * Don't use for: only the event (`findEventIdsOnSlots`).
   */
  findSlotsDatedByGames(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, DatedSlot>>;
  /**
   * What was played in these FINAL slots, by the slot's id: each Match's sides with their outcomes
   * and the teams they are. A slot no event plays is not in the answer. One read however many.
   * Called by: a Season competition's refresh (`SeasonCompetitionStatusService`), which reads its
   * champion off its finals.
   * Don't use for: a slot that is no FINAL, or a score (the game results reads).
   */
  findFinals(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, FinalSlotPlay>>;
}

export interface SlotPlayWriter {
  /**
   * A test slot a root admin started begins at `startsNow` (#3078): its first kickoff (every Match
   * and Game kicking off at the earliest time any of them does) moves to it while still ahead, so its
   * lock passes as a real slot's does when its first game kicks off. Its later games keep their
   * kickoffs, and their picks stay open until them. Called by: `AdminSlotStatusService`, in the unit
   * of work that moved the slot's status.
   * Don't use for: a real slot, whose starts are the feed's: it writes nothing on one.
   */
  startPlayNow(slot: EventSlotKey, startsNow: Date): Promise<void>;
  /**
   * Re-applies a play-in slot's links to its stored matches (10h.2f.2): every given match's advance
   * columns cleared, then set, as a match's advance side is unique. One statement to clear them and
   * one per match, four at most. Called by: `BracketSeatService`, in the unit of work that replaced
   * the links.
   * Don't use for: any other bracket's advances, which its load writes.
   */
  setPlayInAdvances(advances: readonly PlayInMatchAdvances[]): Promise<void>;
}

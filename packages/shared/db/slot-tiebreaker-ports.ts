/**
 * The port for an event slot's tiebreaker game (#2048): what the rule reads of each slot of an
 * event and its Games, and what choosing a tiebreaker game writes.
 */
import type { BackgroundJobRequest, SlotPollStatus, SlotTiebreakerCandidate } from '../domain';

/** One of a slot's Games as a root admin chooses among them. */
export interface SlotTiebreakerChoiceGame extends Omit<SlotTiebreakerCandidate, 'roundNumber'> {
  /** The match the Game is played in. */
  sportEventRoundMatchId: string;
  /** 1 for a single game; a series' games in the order they are played. */
  gameNumber: number;
}

/** One of a slot's Games as the rule reads it. */
export interface SlotTiebreakerGame extends SlotTiebreakerChoiceGame, SlotTiebreakerCandidate {
  /** Whether a side's team is ranked in the slot's stored poll (#2165); false in a slot with no poll. */
  ranked: boolean;
}

/** One slot of an event with its tiebreaker game and every Game played in it, as a root admin's choice reads it. */
export interface SlotTiebreakerChoice {
  /** The event playing the slot. */
  sportEventId: string;
  /** The event slot row (`sport_event_slots.id`). */
  sportEventSlotId: string;
  /** The Season slot it is, as the event DTO's slots name it. */
  seasonSlotId: string;
  tiebreakerGameId: string | null;
  /** Set while a root admin's choice stands; null while the rule's does. */
  chosen: { at: Date; byUserId: string | null } | null;
  /**
   * The Season slot's lock (#3078): once it passes, the slot's tiebreaker game is fixed, as its
   * guesses are, unless that game is cancelled or moved out of the slot.
   */
  locksAt: Date | null;
  /** The slot's Games, by match and game number. */
  games: SlotTiebreakerChoiceGame[];
}

/** One slot of an event as the rule reads it: with its league, its weekly poll and each Game's place in the poll. */
export interface SlotTiebreakerState extends SlotTiebreakerChoice {
  sportLeagueId: string;
  /** Whether the slot's games wait on, or are narrowed by, a weekly poll (#2165). */
  pollStatus: SlotPollStatus;
  games: SlotTiebreakerGame[];
}

/** A slot's tiebreaker game as an email about it tells it. */
export interface TiebreakerGameStart {
  gameId: string;
  /** When the Game is scheduled to start; null until the schedule gives it one. */
  scheduledDate: Date | null;
}

/** What a run of the rule read of a slot: its tiebreaker game and when a root admin chose it, if one did. */
interface SlotTiebreakerRead {
  tiebreakerGameId: string | null;
  chosenAt: Date | null;
}

/**
 * One slot's new tiebreaker game by the rule: written only while the slot still holds what the
 * rule `read`, in the same statement, so a root admin's choice or another run that wrote after
 * the read is never overwritten (#3401).
 */
export interface SlotTiebreakerRuleWrite {
  sportEventSlotId: string;
  tiebreakerGameId: string | null;
  chosen: null;
  read: SlotTiebreakerRead;
}

/** One slot's new tiebreaker game by a root admin's choice: the later intent, written whatever the slot holds. */
interface SlotTiebreakerAdminWrite {
  sportEventSlotId: string;
  tiebreakerGameId: string;
  chosen: { at: Date; byUserId: string };
}

/** One slot's new tiebreaker game, and whether a root admin chose it. */
export type SlotTiebreakerWrite = SlotTiebreakerRuleWrite | SlotTiebreakerAdminWrite;

/** A slot and the Game its tiebreaker is guessed on. */
export interface SlotTiebreakerGameId {
  sportEventSlotId: string;
  gameId: string;
}

export interface SlotTiebreakerRepository {
  /**
   * Every slot of the events with its Games, by event slot id; none for an event that covers no
   * slot. A fixed number of statements however many events (#3117). For the rule, which weighs each
   * Game's round and the slot's poll.
   * Don't use for: a root admin's choice in one slot (`findChoice`) or every slot's Games as
   * they stand (`findChoicesByEvent`), which Game each slot names now (`findTiebreakerGameIds`), or
   * the rule over one slot alone (`findRuleSlot`).
   */
  findBySportEvents(sportEventIds: readonly string[]): Promise<SlotTiebreakerState[]>;
  /**
   * One slot of the event with its Games, each Game's round and the slot's poll: what the rule
   * weighs when only that slot moved. Null when the event does not cover it. Called by: a root
   * admin's move of one slot's start (`SlotTiebreakerService.refreshHeldSlot`).
   * Don't use for: a write that reaches the event's other slots (`findBySportEvents`), or a root
   * admin's choice (`findChoice`).
   */
  findRuleSlot(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerState | null>;
  /**
   * One slot of the event with its Games: what a root admin's choice of its tiebreaker game is
   * decided on and answers with. Null when the event does not cover it.
   * Don't use for: the rule (`findBySportEvents`, `findRuleSlot`), every slot of the event (`findChoicesByEvent`), or
   * the game the slot holds now (`findTiebreakerGame`).
   */
  findChoice(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerChoice | null>;
  /**
   * Every slot of the event with its tiebreaker game and the Games it could be, by event slot id:
   * what the root admin's page lists.
   * Don't use for: the rule, which also weighs rounds and the poll (`findBySportEvents`), or one slot
   * (`findChoice`).
   */
  findChoicesByEvent(sportEventId: string): Promise<SlotTiebreakerChoice[]>;
  /**
   * The tiebreaker game one slot of the event holds now, and when it starts: what an email that the
   * game changed tells. Null when the slot holds none, or the event does not cover it.
   * Don't use for: the Games it could be (`findChoice`).
   */
  findTiebreakerGame(sportEventId: string, seasonSlotId: string): Promise<TiebreakerGameStart | null>;
  /**
   * The tiebreaker Game of each slot of the event that has one, by event slot id: which of its
   * Games a bracket reload must keep, or clear from its slot.
   * Don't use for: choosing a slot's tiebreaker game (`findBySportEvents`, `findChoice`).
   */
  findTiebreakerGameIds(sportEventId: string): Promise<SlotTiebreakerGameId[]>;
  /**
   * Writes each slot's tiebreaker game, a rule's write only while its slot still holds what the
   * rule read, and answers the writes made. `followUps` is given those writes and answers their
   * jobs, which land in the same transaction: all or none.
   * Cases:
   * - rule-write: a slot written only while its game and admin choice are still those read
   * - admin-write: a slot written whatever it holds
   */
  saveTiebreakerGames<W extends SlotTiebreakerWrite>(
    writes: readonly W[],
    followUps: (written: readonly W[]) => Promise<readonly BackgroundJobRequest[]>,
  ): Promise<W[]>;
}

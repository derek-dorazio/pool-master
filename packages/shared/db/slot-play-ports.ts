/**
 * What an event has played in the Season slots it covers (#3994): the events owner's facts that the
 * sport catalog's slots, Season competitions and bracket seats are read beside. Each names the slot
 * by its id; the slot's own facts are the sport catalog's.
 */
import type { FinalSlotMatch, LockTime, MatchStatus, ProviderSyncKind, StartWithPrecision } from '../domain';
import type { CompletedSlotGame } from './player-rating-ports';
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

/** The event that plays a Season slot, and whether a Game of it, not one moved to another, is placed there. */
export interface PlacedSlot {
  sportEventId: string;
  hasPlacedGames: boolean;
}

/** The event that plays a Season slot as a root admin's start entry reads it. */
export interface SlotStartPlay extends PlacedSlot {
  /** Whether a sync that dates slots feeds the event from a provider that names our own keys. */
  fedAtOurKeys: boolean;
}

/** A Game of a slot, with what its lock reads. */
export interface EventLockGame {
  gameId: string;
  status: MatchStatus;
  /** The Game was moved to another (`movedToGameId`): it takes no lock of its own. */
  moved: boolean;
  /** Its kickoff and how precise the feed sent it (`gameKickoffWithPrecisionOf`, #3068). */
  kickoff: StartWithPrecision | null;
  lock: LockTime | null;
}

/** One slot an event plays, with what each of the slot's Games' locks read. */
export interface EventSlotLockGames extends EventSlotKey {
  games: readonly EventLockGame[];
}

/** A slot an event plays, with the kickoffs of the Games that date it. */
export interface EventSlotKickoffs extends EventSlotKey {
  /** Each placed Game's kickoff with its precision (`gameKickoffWithPrecisionOf`); null for one with none. */
  kickoffs: readonly (StartWithPrecision | null)[];
}

/** An event taking a Season slot of its Season (`SlotPlayWriter.takeSlots`). */
export interface EventSlotTake extends EventSlotKey {
  sportLeagueSeasonId: string;
}

/** New Game locks to write (`SlotPlayWriter.writeGameLocks`), each only while the Game's lock has not passed at `now`. */
export interface GameLockWrites {
  games: ReadonlyArray<{ gameId: string } & LockTime>;
  now: Date;
}

/** The event that plays a Season slot, the Season they are in, and whether it is still a draft. */
export interface EventOnSlot {
  id: string;
  sportLeagueSeasonId: string;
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
   * The event that plays a Season slot, its Season and whether it is a draft, or null while none
   * does. Called by: `SeasonSlotSeatsReader`, whose seats a root admin sets only until it is
   * released, `SeasonSlotGamesService`, whose games are, and `SeasonSlotStartService`, for the
   * Season and the event it locks.
   * Don't use for: whether any event plays it (`findEventIdOnSlot`).
   */
  findEventOnSlot(seasonSlotId: string): Promise<EventOnSlot | null>;
  /**
   * What each of these events has played in each of its slots, in the order the event was given
   * them, in one read however many events; empty for events that cover no slot, and for no events.
   * Called by: the slot status refresh (`SlotStatusService`), which works each slot's status out,
   * and a contest's settle (`ContestSettlementService`), which asks whether the games of a slot due
   * again still complete it before it replaces saved standings (#4553).
   * Don't use for: one slot (`findOfSlot`), or where a slot stands (`SlotStatusRepository`).
   */
  findOfEvents(sportEventIds: readonly string[]): Promise<EventSlotPlay[]>;
  /**
   * What one event has played in one of its slots; null when the event does not cover it. Called by:
   * what completing the slot by hand will do (`AdminSlotStatusService`), and why a corrected
   * slot's contests are still due at its settle job's close (`SlotResettleService`).
   * Don't use for: every slot of an event (`findOfEvents`), or a slot's status (`SlotStatusRepository.findSlots`).
   */
  findOfSlot(slot: EventSlotKey): Promise<SlotPlay | null>;
  /**
   * The event that plays a Season slot, or null while none does. Called by: a root admin's move of
   * a slot from its Season (`AdminSlotStatusService`), which an event's slot refuses, and of a slot's
   * window (`SeasonSlotWindowService`), which moves that event's locks, a week's poll fill
   * (`WeekPollFillService`) and a removed start fill (`SeasonSlotStartService`).
   * Don't use for: the event's name or start (`ChampionshipEventReader`).
   */
  findEventIdOnSlot(seasonSlotId: string): Promise<string | null>;
  /**
   * The event that plays each of these Season slots, by the slot's id; a free slot is not in the
   * answer. One read however many. Called by: `SeasonSlotEventsReader`, whose slots a contest covers;
   * `SportLeaguePageReader`, for the event on each slot of the League page's Seasons; `SyncDueWorkReader`,
   * for the event on each slot of a contest whose play order it works out.
   * Don't use for: one slot (`findEventIdOnSlot`).
   */
  findEventIdsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The same, with whether the event has placed a Game with a kickoff in the slot (#2689): its
   * dates then follow its Games. One read however many, and its games. Called by: `SyncSlotsReader`.
   * Don't use for: the kickoffs themselves (`findSlotKickoffs`), or only the event (`findEventIdsOnSlots`).
   */
  findSlotsDatedByGames(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, DatedSlot>>;
  /**
   * The event on each of these Season slots, with whether any Game of it is placed there, its
   * kickoff known or not: the slot's start then follows its Games. By the slot's id; a free slot is
   * not in the answer. One read however many. Called by: `RatingFactsReader`, for the weeks a
   * rating window waits for.
   * Don't use for: whether its Games date it (`findSlotsDatedByGames`), or a root admin's start
   * entry (`findSlotStartPlays`).
   */
  findPlacedSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, PlacedSlot>>;
  /**
   * The test Season slots whose event is still to start at `now` and not cancelled (#2977), by
   * the slot's id: a test slot goes by its event's timing. One read.
   * Called by: `SportLeagueOverviewReader`, for each league's next start.
   * Don't use for: a synced slot, which goes by its own posted start
   * (`SportLeagueSeasonRepository.findNextSlotStarts`).
   */
  findTestSlotsToStart(now: Date): Promise<string[]>;
  /**
   * The COMPLETED Games placed in these Season slots, each with its Match's kickoff and the
   * participants on its sides, in no particular order. One read however many slots; none for none.
   * Called by: `RatingFactsReader`, which puts them in the slots' order.
   * Don't use for: a score, or a Game not over yet (`EventGamesReader`).
   */
  findCompletedGames(seasonSlotIds: readonly string[]): Promise<CompletedSlotGame[]>;
  /**
   * The event on each of these Season slots, with whether any Game of it is placed there and whether
   * a sync of one of these kinds feeds it from a provider that names our own keys (#3290): the event,
   * or a Game of it, has an id at the mapping such a sync reads. A test event loaded from documents
   * is fed so, one made by hand is not. By the slot's id; a free slot is not in the answer. One read
   * however many; none for no slots. Called by: `SlotStartTargetsReader`.
   * Don't use for: the event and its Games alone (`findPlacedSlots`), or the provider's ids
   * (`SportEventRepository.findFeedReference`).
   */
  findSlotStartPlays(seasonSlotIds: readonly string[], syncKinds: readonly ProviderSyncKind[]): Promise<ReadonlyMap<string, SlotStartPlay>>;
  /**
   * Which of these Season slots a released event plays: its games are locked there (#2349). One
   * read; none for no slots. Called by: `SeasonSlotGamesService`.
   * Don't use for: one slot's event (`findEventOnSlot`).
   */
  findReleasedSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * What was played in these FINAL slots, by the slot's id: each Match's sides with their outcomes
   * and the teams they are. A slot no event plays is not in the answer. One read however many.
   * Called by: a Season competition's refresh (`SeasonCompetitionStatusService`), which reads its
   * champion off its finals.
   * Don't use for: a slot that is no FINAL, or a score (the game results reads).
   */
  findFinals(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, FinalSlotPlay>>;
  /**
   * Each slot these events play (test slots too), in the order the event was given them, with what
   * its Games' locks are worked out from (#3077): their status, whether they moved, their kickoff
   * and lock. One read however many events. Called by: `EventLocksReader`, which adds the slots' own
   * facts and the league's lock rule.
   * Don't use for: one slot (`findLockGamesOfSlot`), or a slot's dates (`findSlotKickoffs`).
   */
  findLockGames(sportEventIds: readonly string[]): Promise<EventSlotLockGames[]>;
  /**
   * The same for every event of the sport league not yet completed or cancelled (#3080). One read.
   * Called by: `EventLocksReader`, for what a change of the league's lock profile can move.
   * Don't use for: events known by id (`findLockGames`).
   */
  findUnfinishedLockGames(sportLeagueId: string): Promise<EventSlotLockGames[]>;
  /**
   * The same for one slot of an event; null when the event does not play it. Called by:
   * `EventLocksReader`, for a root admin's change to that slot.
   * Don't use for: the event's other slots (`findLockGames`).
   */
  findLockGamesOfSlot(slot: EventSlotKey): Promise<EventSlotLockGames | null>;
  /**
   * The same for the slot this Game is played in, with all of that slot's Games; null when the event
   * has no such Game. Called by: `EventLocksReader`, for a root admin's lock on one Game.
   * Don't use for: a slot the caller names (`findLockGamesOfSlot`).
   */
  findLockGamesOfGame(sportEventId: string, gameId: string): Promise<EventSlotLockGames | null>;
  /**
   * Each slot these events play whose start is fed, with its placed Games' kickoffs (`gameKickoffOf`),
   * a Game moved to another left out (#2689). A test event made by hand is left out: its slots' dates
   * are a root admin's (#3706). One read however many events (#3117). Called by:
   * `SeasonSlotDatesService`, which dates the slots from them.
   * Don't use for: only whether a slot's Games date it (`findSlotsDatedByGames`), or its locks (`findLockGames`).
   */
  findSlotKickoffs(sportEventIds: readonly string[]): Promise<EventSlotKickoffs[]>;
  /**
   * The Season slots each of these events plays, by the event's id; an event that covers none is not
   * in the answer. One read. Called by: `SeasonSlotDatesService`, for the play-in links between a
   * test event's slots.
   * Don't use for: what the slots are (`SportEventRepository.findSlots`), or the event on a slot (`findEventIdsOnSlots`).
   */
  findSlotIdsOfEvents(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
}

export interface SlotPlayWriter {
  /**
   * The Season slots synced events now play (#2005): a slot that has an event already keeps it. Called
   * by: `SeasonSlotDatesService`, in the unit of work that dates the slots.
   * Don't use for: an event made with its slots (`SportEventRepository.createMany`).
   */
  takeSlots(slots: readonly EventSlotTake[]): Promise<void>;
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
  /**
   * Writes the Games' new lock times (#3077), each only while the Game's lock has not passed: a lock
   * that has passed is never rewritten, whoever asks. One update per distinct lock. Called by:
   * `LockTimeService`, in the unit of work that writes the slots' locks with them.
   * Don't use for: a Season slot's lock (`SportLeagueSeasonRepository.writeSlotLocks`).
   */
  writeGameLocks(input: GameLockWrites): Promise<void>;
}

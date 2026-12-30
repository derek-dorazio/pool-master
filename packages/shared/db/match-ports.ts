/**
 * Repository port for an event's matches (#698): its bracket. The admin loads the whole bracket
 * at once and edits one match at a time; results (#699) and period scores (#772) are written by
 * the head-to-head family.
 */

import type { BackgroundJobRequest, EnterableFactsWrite, FactSource, GamePeriodScore, HomeAway, GameResult, LockTime, MatchPlace, NamedScheduledGame, MatchEnding, MatchSideOutcome, MatchStatus, ParticipantStandingStatus, ProviderCode, ProviderSyncKind, SportEventRoundMatchResults, SportEventRoundMatchGame, SportEventRoundMatchSchedule, SportEventRoundMatchStructure, SportEventRoundSlot, StartPrecision, SportEventRoundMatchScheduledGame, SquaresGameChoice } from '../domain';
import type { SeasonSlotTeam } from './sport-catalog-ports';

/** One side of a match being created (#2046): its fixed number, its team or none yet, and where it plays Game 1. */
export interface MatchSideWrite {
  sideNumber: number;
  sportEventParticipantId: string | null;
  homeAway: HomeAway;
  /** When the team was set (10h.2d): the bracket service gives its seat's time, else the time of the load; left out, not known. */
  teamSetAt?: Date | null;
}

/** One match of a bracket being loaded. `id` is chosen by the caller so links can name it. */
export interface SportEventRoundMatchWrite {
  id: string;
  roundNumber: number;
  matchNumber: number;
  /** Both sides, side 1 and side 2. */
  sides: readonly [MatchSideWrite, MatchSideWrite];
  /** Written onto its Game 1 (#2047): a neutral site is the Game's. */
  isNeutralSite: boolean;
  scheduledDate: Date | null;
  /** How precise `scheduledDate` is (#3068): set with it, null when it is null. */
  scheduledDatePrecision: StartPrecision | null;
  advancesToMatchId: string | null;
  advancesToSideNumber: number | null;
  /** The third-place match a semifinal's loser goes to, and its side (#2353); null for every other match. */
  loserAdvancesToMatchId: string | null;
  loserAdvancesToSideNumber: number | null;
  /** The seed group the match is played inside; null for none. The caller checks it is the event's competition's. */
  seedGroupId: string | null;
  /**
   * Its Game 1's lock, written in the Game's insert (#3376): the lock rule's (`gameLockOf`) for its
   * kickoff, worked out by the caller; null with no kickoff.
   */
  gameOneLock: LockTime | null;
}

/**
 * A match the sync makes from a feed game (#3265): its Game 1 is written holding the game's
 * provider id, so the match is known by that id from the moment it exists, never matched up later
 * by its teams. Null for a match whose Game holds no id of the feed yet (a seated match, or a game
 * whose id another event's Game holds: a moved game, which the score sync settles).
 */
export interface FeedMatchWrite extends SportEventRoundMatchWrite {
  gameOneExternalId: string | null;
}

/**
 * A bracket write from a feed (#3265): the provider whose league mapping its Game 1 ids are
 * written at, and its matches. Every bracket write is a feed's (#3872): a match whose Game holds
 * no id of the feed yet says so with a null `gameOneExternalId`.
 */
export interface FeedBracketWrite {
  providerCode: ProviderCode;
  matches: readonly FeedMatchWrite[];
}

/**
 * A match a bracket reload keeps in place (#3500): an override or the slot's tiebreaker choice holds
 * its Game, and the reload names it again. Its write in the reload carries its own id, so the match,
 * its Game 1, its sides and their results keep theirs.
 */
export interface KeptBracketMatch {
  /** The match's id, which its write in the reload carries. */
  id: string;
  gameOneId: string;
  /**
   * Whether its Game 1's kickoff stays as stored: a kickoff override stands on it, so the feed's
   * kickoff is decided against the override (`decideAutoWrite`) by the sync that loaded the bracket.
   */
  keepsKickoff: boolean;
}

/** What a bracket reload keeps of the stored bracket, and what it removes as named steps (#3500). */
export interface HeldBracket {
  kept: readonly KeptBracketMatch[];
  /** The overrides of the held matches the reload no longer names, removed before their rows. */
  droppedOverrideIds: readonly string[];
  /** The slots whose tiebreaker Game the reload no longer names: the game and who chose it are cleared together. */
  droppedTiebreakerSlotIds: readonly string[];
}

/** A side's team set, or emptied, by its number. */
export interface MatchSideTeam {
  sideNumber: number;
  sportEventParticipantId: string | null;
}

/**
 * What one match edit changes; a value left out keeps what is stored. A match's teams and its
 * neutral site are no edit: a bracket load writes them, and later a result (`applyResults`) or a
 * reseeded round (`placeSides`) fills a side.
 */
export interface SportEventRoundMatchEdit {
  /**
   * Its kickoff and how precise it is (#3068), changed together, null clearing both, and who
   * writes it (#3281): a kickoff is a fact a root admin may also enter, so its write names its source.
   */
  kickoff?: { scheduled: { scheduledDate: Date; scheduledDatePrecision: StartPrecision } | null; source: FactSource };
  /** Side 1's spread (#720). */
  spread?: number | null;
  /** Where each side plays Game 1 (#2046): a provider listing the teams the other way round changes only this. */
  gameOneHomeAway?: readonly { sideNumber: number; homeAway: HomeAway }[];
}

/** One side's score in a Game, and its shoot-out kicks scored when one settled the game. */
export interface GameSideScoreWrite {
  sideNumber: number;
  score: number | null;
  /** Null for a game no shoot-out settled: its SHOOTOUT period goes. */
  shootoutScore: number | null;
}

/**
 * A match's result as it is written (#2046): its status, each side's outcome and, for a
 * single-game match, its Game 1's side scores. Cleared is SCHEDULED with every outcome PENDING.
 */
export interface MatchResultWrite {
  id: string;
  status: MatchStatus;
  ending: MatchEnding;
  /**
   * When a COMPLETED result was written (#1889); null for any other status. It is stored on the
   * single-game match's Game 1 (#2047); a match keeps no completion time of its own.
   */
  completedAt: Date | null;
  outcomes: readonly { sideNumber: number; outcome: MatchSideOutcome }[];
  /**
   * Game 1's side scores in a single-game match, whose Game 1 takes the match's status and
   * completion time with them; null leaves the match's Games as they are (a series). Each side's
   * score is a fact a root admin may also enter (#3284), so scores are written only with who
   * writes them; a cancellation writes none, so names no source.
   */
  gameOne:
    | { gameId: string; scores: readonly GameSideScoreWrite[]; enterableFacts: EnterableFactsWrite }
    | { gameId: string; scores: readonly []; enterableFacts: null }
    | null;
}

/**
 * A match's status while it is played (#1496), rolled up from its Games: IN_PROGRESS, or SCHEDULED
 * or POSTPONED once the provider says it has not started after all. It decides nothing; only a
 * result does. The score is its Games'.
 */
export interface MatchStatusWrite {
  id: string;
  status: Extract<MatchStatus, 'SCHEDULED' | 'IN_PROGRESS' | 'POSTPONED'>;
}

/** One side of a later match, set to the team that advances into it, or emptied. */
export interface MatchSideFill {
  id: string;
  sideNumber: number;
  sportEventParticipantId: string | null;
  /**
   * When the team was set (10h.2d): the later of the feeding match's two sides' times, so a team
   * advanced on a past season's load keeps the bracket's announcement time, never the load's.
   */
  teamSetAt: Date | null;
}

/** A team's core standing in the event, written from the bracket's results. */
export interface BracketStandingWrite {
  sportEventParticipantId: string;
  /** 1 is the champion; teams out in the same round share a place. */
  position: number | null;
  displayPosition: string | null;
  status: ParticipantStandingStatus;
  asOf: Date;
}

export interface MatchResultApply {
  /**
   * The results, in the order they were decided (#3800): a feed's batch of finals, or one result
   * alone. A match named twice takes its last result, with every result's override effects.
   */
  results: readonly MatchResultWrite[];
  /**
   * The later matches' sides the results fill, in order: each winner's next match, when its match
   * advances anywhere, and the loser's third-place match, for a semifinal that sends its loser
   * there (#2353). A side filled twice takes its last team.
   */
  sideFills: readonly MatchSideFill[];
  /** Created or replaced, one per team in the bracket, as it stands after every result. */
  standings: readonly BracketStandingWrite[];
  /** Background jobs the results cause (settling the game's squares contests), written with it. */
  jobs?: readonly BackgroundJobRequest[];
}

/** Each side's own points per period of one Game (#2046), replacing the Game's REGULAR and OVERTIME periods. */
export interface GamePeriodScoresWrite {
  sportEventRoundMatchId: string;
  gameId: string;
  sides: readonly { sideNumber: number; periodScores: readonly GamePeriodScore[] }[];
}

/**
 * Several events' matches as their shape (#3953), from one read of them: what the offerings' event
 * checks and their teams are answered from, with no Game and no result in it.
 */
export interface EventMatchStructures {
  /** Each event's head-to-head matches, by event, then in round and match-number order, without their Games. */
  matches: SportEventRoundMatchStructure[];
  /**
   * The teams seated in each Season slot's matches, by the Season slot's id, FIELD ones too (a golf
   * round or a race seats every competitor): each team once, in round, match and side order; a
   * match still waiting on a side adds only the side it has. A slot with no match is not in the map.
   */
  slotTeams: Map<string, SeasonSlotTeam[]>;
}

/** An event's games of one slot definition, cancelled ones left out. */
export interface SlotGameCounts {
  games: number;
  /** Those with no spread yet (#720). */
  withoutSpread: number;
}

/**
 * An event's head-to-head games as the week-by-week checks read them (#3851): by slot definition,
 * and its opening round's games with a team still to be decided. Counted by the database (#3956).
 */
export interface EventGames {
  /** The event's games of each slot definition it plays, cancelled ones left out. */
  bySlotDefinition: ReadonlyMap<string, SlotGameCounts>;
  /**
   * The games of the event's opening round (its lowest round with a game not cancelled), whatever
   * a contest covers, with a team still to be decided: a pool picked round by round needs only its
   * first round's teams known (#785, #2971).
   */
  undecidedOpeningRound: number;
}

/** How many head-to-head matches an event has (#3964). */
export interface EventMatchCount {
  sportEventId: string;
  matches: number;
}

/** One event's play of one Season slot: the one thing a slot's results are asked by. */
export interface EventSeasonSlot {
  sportEventId: string;
  seasonSlotId: string;
}

/**
 * The reads of scores across several events (#4052): what several boards built side by side each
 * ask of their own slot (`findResultsInSeasonSlot`) or match (`findMatchResults`), joined into one
 * statement.
 * `createGameResultsReader` hands it to the game results reader's batched reads alone, so no other
 * code can hold it.
 */
export interface SlotResultsBatchRepository {
  /**
   * The matches of each named slot of each named event, with their results, by event, then round
   * and match-number order. One statement however many slots. Called by the game results reader's
   * `batchedForLeaderboards`, with the slots several contests' boards asked for together.
   *
   * Don't use for: one board or one settlement (use `findResultsInSeasonSlot`), or a season's or an
   * event's scores: no screen shows them together.
   */
  findResultsOfSlots(slots: readonly EventSeasonSlot[]): Promise<SportEventRoundMatchResults[]>;
  /**
   * The named matches with their Games' results, by id order; an id with no match leaves nothing.
   * One statement however many matches. Called by the game results reader's
   * `batchedForLeaderboards`, with the matches several brackets' boards asked for together.
   *
   * Don't use for: one board or one settlement (use `findMatchResults`), or ids gathered by walking
   * an event.
   */
  findResultsOfMatches(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchResults[]>;
}

/** When one Game locks (#3964), and whose Game it is: what a contest that closes at that Game goes live on. */
export interface GameLock {
  id: string;
  sportEventId: string;
  locksAt: Date | null;
}

/** When one Game locks and when it kicks off (#3964): what a contest on that Game shows as its lock and its first game. */
export interface GameTimes extends GameLock {
  /** The kickoff (`gameKickoffOf`): Game 1's is its match's, a later Game's its own. Null while the feed has none. */
  startsAt: Date | null;
}

/**
 * A match postponed, or with a Game now played elsewhere (#4064), and what says whether its picks
 * are void (`gamePickVoidReasonOf`): its status and where each of its Games moved.
 */
export interface PostponedOrMovedMatch {
  id: string;
  seasonSlotId: string;
  status: MatchStatus;
  games: readonly Pick<SportEventRoundMatchScheduledGame, 'movedToGameId'>[];
}

/** What says whether a Game is still played in its slot (#3440), read by `gamesOffReasonOf`: its status, and the Game it was moved to. */
export type GameInSlot = Pick<SportEventRoundMatchScheduledGame, 'id' | 'status' | 'movedToGameId'>;

/** The soonest lock of an event's Games a squares contest can still be played on (#4064). */
export interface NextSquaresLock {
  sportEventId: string;
  locksAt: Date;
}

export interface SportEventRoundMatchRepository {
  /**
   * How many head-to-head matches each of these events has (#3964), counted by the database: one
   * row per event that has any, a golf round's or a race's FIELD match not counted. For the event
   * games reader's `gameCounts` (what an email says of an event). One statement however many events.
   *
   * Don't use for: the matches themselves (use `findShapesInSeasonSlots` for named slots).
   */
  countBySportEvents(sportEventIds: readonly string[]): Promise<EventMatchCount[]>;
  /**
   * Which of these events' named Season slots have their matchups known (#4103), as Season slot ids
   * in id order: the slot has a head-to-head match that is not cancelled, and every side of each such
   * match has its team. The database decides it, so no match is loaded. For the event games
   * reader's `slotsWithMatchupsKnown` (may a week's picks open). One statement however many
   * events and slots.
   *
   * Don't use for: the matchups themselves (use `findShapesInSeasonSlots`); whether a field
   * contest's slot still waits on a team, where a slot with no match waits on nothing
   * (`isSlotFieldDecided`); a slot played as a field, which has no matchups and is never answered.
   */
  findSlotsWithMatchupsKnown(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<string[]>;
  /**
   * The event's head-to-head matches that are postponed or have a Game now played elsewhere
   * (#4064), in round and match-number order, each with its Season slot: usually none. For the event
   * games reader's `gamesOutOfSlot`, which says why each one's picks are void. One statement.
   *
   * Don't use for: which slot a game moved to (use `findMovedToSlots`); a slot's games (use
   * `findSchedulesInSeasonSlots`); the Games a contest closed at (use `findGamesLockingAt`).
   */
  findPostponedOrMoved(sportEventId: string): Promise<PostponedOrMovedMatch[]>;
  /**
   * The Games of the event's named Season slots whose lock is exactly `locksAt` (#3440), in id order,
   * each with its status and where it moved. The caller gives the lock the slots closed at, never
   * worked out here: a Game cancelled or moved before then keeps an older lock the slots no longer
   * follow. None when no Game holds it, as when a root admin set the slot's lock or its window gave
   * it, and none for a slot played as a field. One statement. For the event games reader's
   * `openingGamesOff`.
   *
   * Don't use for: when the slot locks (its own `locksAt`); every postponed game of the event (use
   * `findPostponedOrMoved`); a named Game (use `findGamesInSlot`).
   */
  findGamesLockingAt(sportEventId: string, seasonSlotIds: readonly string[], locksAt: Date): Promise<GameInSlot[]>;
  /**
   * The named Games' statuses and where each moved (#3440), in id order; an id with no Game leaves
   * nothing. The ids come from the caller's own rows (the Game a squares contest is on). For the
   * event games reader's `namedGamesOff`. One statement however many ids.
   *
   * Don't use for: a Game's times (use `findGameLocks` or `findGameTimes`); its sides (use
   * `findScheduledGames`); the Games a slot closed at (use `findGamesLockingAt`).
   */
  findGamesInSlot(gameIds: readonly string[]): Promise<GameInSlot[]>;
  /**
   * The event's Games a squares contest can be played on now (#711, #2050, #4064), with the match
   * each is a Game of as its shape, in id order: a Game of a head-to-head match in a slot that takes squares
   * (`squaresEligible`: a two-legged tie or a short series says no), still to be played, its lock
   * after `now` (#3078; one with no lock yet is left out), and no period of play scored, which the
   * database checks, so no score is read. For the event games reader's `squaresGameChoices`. One statement.
   * Due: a Game's lock passes: the lock is a time no status holds, and no squares contest can be made on the Game from then.
   *
   * Don't use for: only when the next one locks (use `findNextSquaresLocks`); whether one named Game
   * is among them (use `findSquaresGameSlot`); the Game a squares contest is on (use `findGameLocks`
   * or `findResultsByGameIds`).
   */
  findSquaresGames(sportEventId: string, now: Date): Promise<SquaresGameChoice[]>;
  /**
   * The Season slot a named Game is played in (#4064), by the Game's id, or null when it is not one
   * of these events' `findSquaresGames` Games now. For the event games reader's `squaresGameSlot`
   * (Create contest checks the Game it is sent). One statement however many events.
   * Due: the Game's lock passes, as in `findSquaresGames`, and no squares contest can be made on it from then.
   *
   * Don't use for: the Games to choose from (use `findSquaresGames`); the slot of any other Game.
   */
  findSquaresGameSlot(sportEventIds: readonly string[], gameId: string, now: Date): Promise<string | null>;
  /**
   * The soonest lock among each event's `findSquaresGames` Games (#4064), worked out by the
   * database, by event id; an event with no such Game leaves nothing. For the event games reader's
   * `nextSquaresLocks` (when a squares contest made now would close). One statement however many events.
   * Due: a Game's lock passes, as in `findSquaresGames`, and the next one's is the soonest.
   *
   * Don't use for: the Games to choose from (use `findSquaresGames`); a contest's own Game's lock
   * (use `findGameLocks`).
   */
  findNextSquaresLocks(sportEventIds: readonly string[], now: Date): Promise<NextSquaresLock[]>;
  /**
   * Which of these events' named Season slots still have a game to lock (#4110), by Season slot id,
   * in id order: a slot holding a Game 1 whose lock is after `now`, of a head-to-head match a weekly
   * pick can stand on, so no cancelled or postponed one, nor one whose every Game moved to another
   * slot (`gamePickVoidReasonOf`). For the event games reader's `slotsStillToLock`. One statement
   * however many events and slots, reading one row for each slot and no game.
   * Due: a Game's lock passes: the lock is a time no status holds, and its slot has one fewer game to lock from then.
   *
   * Don't use for: when a slot starts to lock (the slot's own `locksAt`); one Game's lock (use
   * `findGameLocks`); the games themselves (use `findSchedulesInSeasonSlots`).
   */
  findSlotsStillToLock(sportEventIds: readonly string[], seasonSlotIds: readonly string[], now: Date): Promise<string[]>;
  /**
   * When the last result of one round of the event went in (#4064): the latest completion time
   * among the Games of its completed head-to-head matches, worked out by the database, or null when
   * it has none (every match cancelled, or none played). For the event games reader's
   * `roundCompletedAt` (a finished round's standings email). One statement.
   *
   * Don't use for: whether the round is finished (a rule over its matches' statuses,
   * `lastFinishedMatchRound`); one match's completion (`matchCompletedAt` over its schedule).
   */
  findRoundCompletedAt(sportEventId: string, roundNumber: number): Promise<Date | null>;
  /**
   * Which of these field rows are seated in one of the event's head-to-head matches (#3964): the
   * ids, of those asked about, that are a side of a match, each once. For the event games
   * reader's `seatedFieldRows` (may this row be removed or dropped). A FIELD match seats every
   * competitor and is not counted.
   *
   * Don't use for: every team of an event or a slot (use `findStructuresBySportEvents`'s
   * `slotTeams`); who is knocked out (use `findShapesInSeasonSlots`).
   */
  findSeatedFieldRowIds(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<string[]>;
  /**
   * These events' head-to-head matches played in the named Season slots, as their shape (#3964),
   * each event's in round and match-number order: no Game, no score. For a rule over those slots'
   * matchups alone (who lost before a slot, whether a field contest's slot still waits on a team), asked through
   * the event games reader. A slot with no match leaves nothing. One statement however many
   * events and slots.
   *
   * Don't use for: whether a slot's matchups are known (use `findSlotsWithMatchupsKnown`); a whole
   * event's matchups (use `findShapesBySportEvents`); a Game's lock (use
   * `findGameLocks`); a whole event's game times (use `findSchedulesBySportEvents`); a score (use
   * `findResultsBySportEvent`).
   */
  findShapesInSeasonSlots(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * Each of these events' head-to-head matches as their shape (#3955, #3964): rounds, sides and
   * advancement, each event's in round and match-number order, with no Game, no score and no
   * slot team. For a check over an event's whole bracket (the bracket and knockout checks, adding
   * rounds), asked through the event games reader's `eventShapes`. An event with no match leaves
   * nothing; a FIELD match is no head-to-head match. One statement however many events.
   *
   * Don't use for: named slots' matchups (use `findShapesInSeasonSlots`); the slots' teams too
   * (use `findStructuresBySportEvents`); the Games' times too (use `findSchedulesBySportEvents`); a
   * count (use `countBySportEvents` or `countWeekGamesBySportEvents`); a Game's lock (use
   * `findGameLocks`); a score (use
   * `findResultsBySportEvent`).
   */
  findShapesBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * Every head-to-head match of these events as its schedule (#3964), each event's in round and
   * match-number order: its shape, and each Game's kickoff, lock, status, moved-to and where each
   * side plays. No score and no period score is read. For a rule that reads whole events' matchups
   * and game times together (the feed's placement of games), asked through the event games reader's
   * `gameSchedules`. An event with no match leaves nothing. One statement however many events.
   *
   * Don't use for: a rule that reads no Game (use `findShapesBySportEvents` for whole events,
   * `findShapesInSeasonSlots` for named slots); the lock of Games a row names (use `findGameLocks`); a score (use `findResultsBySportEvent` for one event,
   * `findResultsByGameIds` for named Games).
   */
  findSchedulesBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * These events' head-to-head matches played in the named Season slots as their schedule (#4052),
   * each event's in round and match-number order: the shape, and each Game's kickoff, lock, status
   * and where each side plays. No score. For a board listing one week's games after it settled, a
   * weekly pick sheet and a draft's reminder, asked through the event games reader's `slotSchedules`. One statement however many events and slots.
   *
   * Don't use for: a rule that reads no Game (use `findShapesInSeasonSlots`); whole events (use
   * `findSchedulesBySportEvents`); matches a pick names (use `findSchedulesByMatchIds`); a score
   * (use `findResultsInSeasonSlot`).
   */
  findSchedulesInSeasonSlots(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * The named matches as their schedule (#4052), in id order; an id with no match leaves nothing.
   * No score. For the games shown picks are on, whose ids the pick rows hold, asked through the
   * event games reader's `matchSchedules`. One statement however many matches.
   *
   * Don't use for: every game of a week (use `findSchedulesInSeasonSlots`), ids gathered by walking
   * an event, or a score (use `findResultsInSeasonSlot`).
   */
  findSchedulesByMatchIds(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * The named Games as they are scheduled (#4052), in id order, each with its match's shape: kickoff,
   * lock, status and where each side plays. No score. An id with no Game, or a FIELD round's, leaves
   * nothing. The ids come from the caller's own row or its route. Asked through the event games
   * reader's `scheduledGames`. One statement however many ids.
   *
   * Don't use for: a Game's lock alone (use `findGameLocks`); a Game's score (use
   * `findResultsByGameIds`); every Game of a match (use `findSchedulesByMatchIds`).
   */
  findScheduledGames(gameIds: readonly string[]): Promise<NamedScheduledGame[]>;
  /**
   * The head-to-head match at one place of an event, its round and number in it, as its shape
   * (#4052), or null when there is none there. For an edit of one match a route names by its place.
   *
   * Don't use for: a match whose id the caller holds; a round's or an event's matches (use
   * `findShapesBySportEvents`).
   */
  findShapeAtPlace(sportEventId: string, place: MatchPlace): Promise<SportEventRoundMatchStructure | null>;
  /**
   * When each of the named Games locks (#3964), in id order; an id with no Game leaves nothing.
   * The ids are read from the caller's own rows (a squares contest's rules name its Game). For
   * the event games reader's `gameLocks` (go-live and pick windows at a Game's lock). One statement however many ids.
   *
   * Don't use for: a Game's kickoff too (use `findGameTimes`); a Game's result (use `findResultsByGameIds`); every Game time of an event (use
   * `findSchedulesBySportEvents`).
   */
  findGameLocks(gameIds: readonly string[]): Promise<GameLock[]>;
  /**
   * When each of the named Games locks and kicks off (#3964), in id order; an id with no Game leaves
   * nothing. The match is read only for its Game 1's kickoff. The ids are read from the caller's own
   * rows (the Game a squares contest is on). For the event games reader's `gameTimes`. One statement
   * however many ids.
   *
   * Don't use for: a lock alone (use `findGameLocks`); a Game's status or sides (use
   * `findScheduledGames`); every Game time of an event (use `findSchedulesBySportEvents`).
   */
  findGameTimes(gameIds: readonly string[]): Promise<GameTimes[]>;
  /**
   * One event's head-to-head matches played in one Season slot, with their results (#4052): every
   * Game's side scores, shoot-out and period scores, in round and match-number order. For a week
   * being played (its picks scored, its scores shown), settling that week, and a bracket's final
   * total, asked through the game results reader's `slotResults`.
   *
   * Don't use for: a settled week's board (it reads what settlement saved); who won or who is out
   * (use `findShapesInSeasonSlots`); kickoffs (use `findSchedulesInSeasonSlots`); every match of an
   * event (use `findResultsBySportEvent`); several slots, one call after another (the leaderboard
   * batcher's `findResultsOfSlots`).
   */
  findResultsInSeasonSlot(sportEventId: string, seasonSlotId: string): Promise<SportEventRoundMatchResults[]>;
  /**
   * The results of the Games a row names (#3964): a squares grid's Game, an overridden Game.
   * Each Game found, in id order, with both sides' scores, shoot-out and
   * period scores, and the match it is a Game of as its shape; an id with no Game leaves nothing.
   * The ids are read from the caller's own rows, never gathered by walking an event's or a
   * season's games: an event's results are `findResultsBySportEvent`'s. One read however many ids.
   * Asked through the game results reader's `gameResult` and `gameResults` (a squares grid, a side's
   * line, an override), and by the result writers: a side's line or periods, one side's final, and a
   * refused batch's count of the results it would have changed.
   *
   * Don't use for: every game of an event (use `findResultsBySportEvent`); a Game's lock alone
   * (use `findGameLocks`); a list of games across events, which shows no score; a score shown
   * without its match (use `findGameInEvent`).
   */
  findResultsByGameIds(gameIds: readonly string[]): Promise<GameResult[]>;
  /**
   * One Game of one event with both sides' scores, shoot-out and period scores (#4177), or null when
   * the event has no such Game. Nothing of its match is read. The ids come from a route. Asked
   * through the game results reader's `eventGameResult`.
   *
   * Don't use for: a Game with its match, as a squares grid or a side's line needs (use
   * `findResultsByGameIds`); several Games; a Game's status or kickoff (use `findScheduledGames`).
   */
  findGameInEvent(sportEventId: string, gameId: string): Promise<SportEventRoundMatchGame | null>;
  /**
   * One match with every Game of it and their results (#4052), or null when there is no such match.
   * For a series counted again after one of its Games' scores was corrected, which reads the other
   * Games.
   *
   * Don't use for: one Game (use `findResultsByGameIds`); a match found by walking an event; several
   * matches, one call after another (use `findResultsInRound`, or `findResultsBySportEvent`).
   */
  findMatchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults | null>;
  /**
   * One round's head-to-head matches with their results (#4052), in match-number order. For whether a
   * round can be called off, which reads each Game's status and whether it holds a period score.
   *
   * Don't use for: whether a round has begun (use `roundHoldsPeriodScore` with the matches' shape);
   * the call-off itself, whose write works out the whole event's standings (use `findResultsBySportEvent`).
   */
  findResultsInRound(sportEventId: string, roundNumber: number): Promise<SportEventRoundMatchResults[]>;
  /**
   * Whether any Game of one round holds a period score (#4052): a game whose feed sent a quarter's
   * score before its status moved has begun. A shoot-out is no period of play. For placing a reseeded round, which must not have begun.
   *
   * Don't use for: a period score itself, or which match holds one (use `findResultsInRound`).
   */
  roundHoldsPeriodScore(sportEventId: string, roundNumber: number): Promise<boolean>;
  /**
   * One event's head-to-head matches with their results (#3964), in round and match-number order:
   * every Game with both sides' scores, shoot-out and period scores. One event only: no read
   * answers several events' scores, and a caller that needs kickoffs, locks or statuses asks for
   * the schedule. A golf round's or a race's FIELD match is no part of them: it is read as its
   * side results (#2008). Called by the result writers (a score write, the bracket's advance), and by
   * the leaderboard and settlement of a contest scoring teams by the games they win (#3985). No route answers it.
   *
   * Don't use for: a Game's lock (use `findGameLocks`), or any question that reads no score: who
   * is seated (`findSeatedFieldRowIds`), how many games (`countBySportEvents`), named slots'
   * matchups (`findShapesInSeasonSlots`) or a whole event's game times
   * (`findSchedulesBySportEvents`). The Games a row already names (use
   * `findResultsByGameIds`); several events (there is no such read: ask one event at a time, live or
   * being settled).
   */
  findResultsBySportEvent(sportEventId: string): Promise<SportEventRoundMatchResults[]>;
  /**
   * Several events' matches as their shape (#3953): no Game, no side result and no period score is
   * read, so a check of the games' structure never pays for their scores. One read however many
   * events, an event with no match leaving nothing.
   *
   * Don't use for: the matches without the slots' teams, since `slotTeams` joins every side to its
   * team's name (use `findShapesBySportEvents`, or `findShapesInSeasonSlots` for named slots); a
   * count (use `countBySportEvents`); a Game's lock (use `findGameLocks`); a Game's time or status
   * (use `findSchedulesBySportEvents`); a score (use `findResultsBySportEvent` or `findResultsByGameIds`).
   */
  findStructuresBySportEvents(sportEventIds: readonly string[]): Promise<EventMatchStructures>;
  /**
   * Each of these events' head-to-head games as the week-by-week checks count them (#3851, #3956),
   * counted by the database: by slot definition, those of them without a spread, and the opening
   * round's undecided ones; a cancelled game or a FIELD match is not counted. Every event asked
   * about is in the answer, one with no game with nothing counted. Four statements however many
   * events. For the event games reader's `weekGameCounts` (whether Create contest takes a survivor or
   * pick'em setup on an event).
   *
   * Don't use for: the shape of an event's matches, which the bracket and
   * knockout checks read (`findShapesBySportEvents`); a number of matches to show
   * (`countBySportEvents`).
   */
  countWeekGamesBySportEvents(sportEventIds: readonly string[]): Promise<Map<string, EventGames>>;
  /**
   * The slot each of these matches was moved to (#2016): the slot of the Game its Game was moved
   * to, by the moved match's id, in one read. A match not moved is left out. For the event games
   * reader's `movedToSlots` (the words on a voided pick).
   *
   * Don't use for: which of an event's games moved (use `findPostponedOrMoved`).
   */
  findMovedToSlots(sportEventRoundMatchIds: readonly string[]): Promise<Map<string, SportEventRoundSlot>>;
  /**
   * Replaces every match of the event with `matches`, each with its two sides and its Game 1
   * (#2007, #2046), all or none. Every round named must exist. Each bracket write takes the
   * background jobs it causes (#1466) and writes them with it.
   * It also gives each Game 1 its provider id at the league's mapping, in the same
   * transaction (#3265); the event's old Games go first, so their ids are free again. A match
   * `held` keeps is written in place, its ids kept, and `held`'s named removals go first (#3500).
   * The cost is a fixed number of statements, plus about seven for each match an override holds (its
   * match, its sides emptied where the team changes, then each side, its Game and two side
   * results, each written in place); never one per match.
   */
  replaceBracket(sportEventId: string, matches: FeedBracketWrite, jobs?: readonly BackgroundJobRequest[], held?: HeldBracket): Promise<void>;
  /**
   * Adds `matches` to the event, each with its two sides and its Game 1, as `replaceBracket` writes
   * them (each Game 1 with its provider id), all or none, leaving every stored match as it is
   * (#2241). Every round named must exist.
   */
  addMatches(sportEventId: string, matches: FeedBracketWrite, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /** Writes one match's edit, with the jobs that follow it. */
  edit(id: string, edit: SportEventRoundMatchEdit, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Writes each match's status while it is played, all or none. A match that has since been given
   * a result or cancelled keeps it: only a scheduled, postponed or in-progress match takes one.
   */
  applyStatuses(statuses: readonly MatchStatusWrite[], jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /** Both sides of each match given, all or none: a reseeded round's teams placed (#722), set at `at`. */
  placeSides(matches: readonly { id: string; sides: readonly MatchSideTeam[] }[], at: Date, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Results entered or cleared, the sides they fill and the standings they leave, all or none, in
   * a fixed number of statements however many results (#3800), but for each side result's score,
   * one row at a time until #2834.
   */
  applyResults(apply: MatchResultApply): Promise<void>;
  /**
   * Writes one Game's period scores (#772, #2046) as `source`, who a write of a fact a root admin
   * may also enter always names (#3281), with any background jobs it causes in the same transaction.
   */
  saveGamePeriodScores(write: GamePeriodScoresWrite & { source: FactSource }, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
}

/** A Game's id at one provider (#4035): which feed game the Game is. */
export interface GameProviderId {
  gameId: string;
  /** The provider's game id. */
  externalId: string;
}

/** A Game with the one provider's id for it, when it has one (#2007). */
export interface ProviderMappedGame {
  game: SportEventRoundMatchGame;
  /** The provider's game id the Game is mapped to; null while it has none at this provider. */
  externalId: string | null;
}

/** A Game the score sync creates, for a series game it has not seen before, with its provider id. */
export interface SportEventRoundMatchGameCreate {
  id: string;
  sportEventId: string;
  sportEventRoundMatchId: string;
  sportEventSlotId: string;
  gameNumber: number;
  /** As its match's other Games (#2047): a series is played where its Game 1 is, until the provider says. */
  isNeutralSite: boolean;
  /** When it starts: a test series' Game as a root admin enters it (#2031); null where the sync has no time for it. */
  scheduledDate: Date | null;
  /** How precise `scheduledDate` is (#3068): set with it, null when it is null. */
  scheduledDatePrecision: StartPrecision | null;
}

/** A Game's provider score, written as the provider reports the game (#2007, #2046). */
export interface SportEventRoundMatchGameScoreWrite {
  id: string;
  sportEventRoundMatchId: string;
  status: MatchStatus;
  /** Each side's score, where it played this game, and its shoot-out kicks scored. */
  sides: readonly (GameSideScoreWrite & { homeAway: HomeAway })[];
  /** When a COMPLETED game was written; null in any other status. */
  completedAt: Date | null;
}

/**
 * What one score sync writes to an event's Games, all or none: the Games it creates, the provider
 * ids it maps (a mapping moves to its new Game, taking the place of the Game's old id at the
 * provider), the Games it marks moved and each Game's score.
 */
interface SportEventRoundMatchGameSyncBase {
  /** The event whose Games these are: its league's mapping of the provider holds the ids `mapped` writes (#2678). */
  sportEventId: string;
  /** The provider whose ids `mapped` writes; null for a root admin's test Game (#2031), which maps none. */
  providerCode: ProviderCode | null;
  created: readonly SportEventRoundMatchGameCreate[];
  mapped: readonly { sportEventRoundMatchGameId: string; externalId: string }[];
  moved: readonly { id: string; movedToGameId: string }[];
}

/**
 * A Game write's kickoffs, periods and side scores, the facts a root admin may also enter (#3281,
 * #3284), with who writes them.
 */
interface SourcedGameFacts {
  /** Each Game's status and each side's score in it (a side's score is a fact an admin may correct). */
  scores: readonly SportEventRoundMatchGameScoreWrite[];
  /** A series' later Games whose kickoff the write set or moved (#2773): each with its new one. */
  rescheduled: readonly ({ id: string } & ({ scheduledDate: Date; scheduledDatePrecision: StartPrecision } | { scheduledDate: null; scheduledDatePrecision: null }))[];
  /**
   * Games whose periods of play the sync replaces (#2476), its shoot-out kept: each with every
   * period it now has, none to clear them. A Game left out keeps its periods.
   */
  periods: readonly GamePeriodScoresWrite[];
  /** Who writes these kickoffs and periods, when, and what the write does to their standing overrides, written with it. */
  enterableFacts: EnterableFactsWrite;
}

/** A Game write that touches none of those facts: it names no kickoff, no periods and no score, so it names no source. */
interface NoEnterableGameFacts {
  scores: readonly [];
  rescheduled: readonly [];
  periods: readonly [];
  enterableFacts: null;
}

/**
 * One Game write: what every one carries, and either the enterable facts with their source or
 * none of them. A write of a kickoff, of periods or of a score that does not say who writes it does not compile.
 */
export type SportEventRoundMatchGameSync = SportEventRoundMatchGameSyncBase & (SourcedGameFacts | NoEnterableGameFacts);

/** A Game a provider league names by an id (#3288), with its event and league. */
export interface GameNamedAtProvider {
  sportLeagueId: string;
  sportEventId: string;
  sportEventRoundMatchGameId: string;
  providerGameId: string;
}

/** A Game of another event that holds a provider's game id: the Game and event a moved game leaves. */
export type GameHeldElsewhere = Pick<GameNamedAtProvider, 'providerGameId' | 'sportEventRoundMatchGameId' | 'sportEventId'>;

/** A Game a provider's notification names, and the event it is in. */
export type NotifiedGame = Pick<GameNamedAtProvider, 'sportEventRoundMatchGameId' | 'sportEventId'>;

/** A Game's id at a provider mapping, to add where the Game has none there (#3288). */
export interface GameProviderIdRow {
  sportEventRoundMatchGameId: string;
  sportLeagueProviderMappingId: string;
  externalId: string;
}

/** Repository port for the Games of an event's matches (#2007) and their provider ids. */
export interface SportEventRoundMatchGameRepository {
  /**
   * The Games the provider league names by these ids, of leagues whose sync of `kind` reads a
   * mapping to it (#3288), each with its event, by Game id. A moved Game's place is its newer
   * one's. One read however many ids.
   * Called by: `ProviderDocumentService`, for the events a SCORES or BOX_SCORES document is for.
   * Don't use for: an event's Games with their scores (`findBySportEvent`).
   */
  findNamedAtProviderLeague(providerLeagueId: string, kind: typeof ProviderSyncKind.SCORES | typeof ProviderSyncKind.BOX_SCORES, providerGameIds: readonly string[]): Promise<GameNamedAtProvider[]>;
  /**
   * The ids of the league's Games not moved to another (#3288), of real events only (#3290), by id.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: one event's Games (`findBySportEvent`).
   */
  findIdsOfSportLeague(sportLeagueId: string): Promise<string[]>;
  /**
   * Adds each of these of the league's Games' ids where the Game holds none at the mapping yet, in
   * one write, and answers how many it added: one held there already is left as it is.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: the ids a feed's sync places (`applySync`).
   */
  addMissingProviderIds(sportLeagueId: string, rows: readonly GameProviderIdRow[]): Promise<number>;
  /**
   * The id of one side's result row in the Game (#3281): what an admin's override of the side's
   * scores hangs on. Null for a side with no result yet, and for no such Game.
   * Don't use for: a side's scores themselves.
   */
  findSideResultId(gameId: string, sideNumber: number): Promise<string | null>;
  /**
   * The provider's id of each Game of the event that holds one, by the Game's id (#4035): the ids at
   * the mapping of the event's league its syncs read, and no other column of a Game. What the feed's
   * placement of games matches feed games by, asked through the event games reader's
   * `gameProviderIds`. One statement however many Games.
   *
   * Don't use for: a Game with its scores (the match port's `findResultsBySportEvent`); an id another event's Game holds
   * (use `findProviderIdsHeldElsewhere`).
   */
  findProviderIdsBySportEvent(sportEventId: string, providerCode: ProviderCode): Promise<GameProviderId[]>;
  /**
   * The event's Games that hold one of these provider game ids, each with its id there, by Game
   * (#4052): at the mapping of the event's league its syncs read, and no other column of a Game. An
   * id no Game of the event holds is left out. Called by a refused batch's count of the results that
   * differ, which has the feed's ids in hand. One statement however many ids.
   *
   * Don't use for: every Game's id (use `findProviderIdsBySportEvent`); a Game with its scores (use
   * `findBySportEvent`); an id another event's Game holds (use `findProviderIdsHeldElsewhere`).
   */
  findGameIdsByProviderExternalIds(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<GameProviderId[]>;
  /**
   * Which of these provider game ids a Game of another event in the same league holds (#4035), at the
   * mapping of the event's league its syncs read, each once in id order: a game the feed moved here
   * from another event. The ids are ones no Game of this event holds. For the feed's placement,
   * asked through the event games reader's `providerIdsHeldElsewhere`. One statement however many ids.
   *
   * Don't use for: the Game that holds an id (use `findGamesHeldElsewhere`); this event's own
   * Games' ids (use `findProviderIdsBySportEvent`).
   */
  findProviderIdsHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<string[]>;
  /**
   * Every Game of the event's matches with its side results and period scores, and the provider's id
   * for each, by match and game number. Called by the score sync's writer, which compares each score.
   *
   * Don't use for: matching a feed's game ids, which reads only those (use
   * `findGameIdsByProviderExternalIds`); the Games' provider ids alone (use `findProviderIdsBySportEvent`);
   * their times and statuses (use the match port's `findSchedulesBySportEvents`).
   */
  findBySportEvent(sportEventId: string, providerCode: ProviderCode): Promise<ProviderMappedGame[]>;
  /**
   * The Games of other events in the same league that hold these provider game ids, each with the id,
   * its Game and its event, at the mapping of the event's league its syncs read (#2678), in no order:
   * a game id is one league mapping's, never assumed across leagues. For the score sync, which moves
   * each here from the event the feed moved it out of. One statement however many ids.
   *
   * Don't use for: which ids are held elsewhere and nothing of the Games (use
   * `findProviderIdsHeldElsewhere`); a webhook's game (use `findNotifiedGames`).
   */
  findGamesHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<GameHeldElsewhere[]>;
  /**
   * The Games a provider's notification names by its game id, each with its event, in no order: at
   * every league's selected mapping of the one provider league the webhook names (#2678), so one Game
   * a league at most.
   *
   * Don't use for: a sync's game ids, which are its event's league's (use
   * `findGameIdsByProviderExternalIds` and `findGamesHeldElsewhere`).
   */
  findNotifiedGames(providerCode: ProviderCode, providerLeagueCode: string, providerGameId: string): Promise<NotifiedGame[]>;
  /** One score sync's writes, all or none, with the jobs that follow them. */
  applySync(sync: SportEventRoundMatchGameSync, jobs?: readonly BackgroundJobRequest[]): Promise<void>;
  /** Records when a provider's notification about each of these Games arrived (#1499). */
  recordProviderNotification(gameIds: readonly string[], receivedAt: Date): Promise<void>;
  /**
   * Records when a provider's notification about each of these events themselves arrived (#2008),
   * on each event's Games in play then (`gameInPlayWhere`): a golf tournament's current round. An
   * event with no Game in play, such as a round whose first score has not come, records nothing.
   * Due: a Game in play at `receivedAt` (its start come, not overdue): the notification is recorded on it.
   */
  recordEventNotification(sportEventIds: readonly string[], receivedAt: Date): Promise<void>;
}

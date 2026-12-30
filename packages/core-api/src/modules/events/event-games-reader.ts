/**
 * An event's games as the rest of the app asks about them (#3964): who is seated and who is out,
 * how many games there are, and when each Game kicks off and locks. A Game, its sides, its
 * schedule and its lock are facts of the event, so this reader owns the questions about them and
 * holds the match repository. Other services ask it, and
 * never read an event's matches themselves.
 *
 * Each method is one question and answers it from a read of no more than the question names: a
 * count is counted by the database, a check of known field rows reads those rows' sides, a rule
 * over named slots reads those slots' matches. It hands out typed match rows only where the caller
 * is itself a rule over them (`slotShapes` for a rule over named slots' matchups, `gameSchedules` over
 * a whole event's matchups and game times together), and then at the depth the rule reads.
 * Nothing here reads a score: a Game's result is asked of the results reads, one event at a time
 * (`rules/architecture-rules.md` §5 *One function per question* and *Every data call says what
 * it is for*).
 */

import type { EventGames, EventMatchStructures, GameLock, GameProviderId, GameTimes, SportEventRoundMatchGameRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { atMostOne, gamePickVoidReasonOf, gamesOffReasonOf, inSquaresChoiceOrder, knockedOutBefore, type PredictionVoidReason, type ProviderCode, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure, type SquaresGameChoice, type MatchPlace, type NamedScheduledGame, type SportEventRoundSlot } from '@poolmaster/shared/domain';
import { BatchedRead, batchedByIds } from '../../core/batched-read';

/** How many games an event has. */
export interface EventGameCount {
  /** Its head-to-head games: a single game counts once, and so does a best-of series or a tie over legs. */
  games: number;
}

/** A game that will not be played in its Season slot (#2016): which slot that is, and why the picks on it are void. */
export interface GameOutOfSlot {
  sportEventRoundMatchId: string;
  seasonSlotId: string;
  reason: PredictionVoidReason;
}

export interface EventGamesReads {
  /**
   * Which of these field rows are seated in the event's games: each of `fieldRowIds` that is a
   * side of one of its head-to-head matches. What says a field row is in the bracket, so it cannot
   * be removed or dropped from the field. Called by the field's remove and drop rules, with the
   * rows they are about to change.
   *
   * Don't use for: every team seated in an event (no caller needs the whole set; a rule over a
   * slot's matchups uses `slotShapes`); who is still in the event (use `knockedOutBefore`).
   */
  seatedFieldRows(sportEventId: string, fieldRowIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The teams (field row ids) out of the event before a slot (`knockedOutBefore`): each that lost a
   * decided match played in one of `earlierSeasonSlotIds`, the event's slots before it in play
   * order. Only those slots' matches are read. What a later slot's tier set leaves out. Called by
   * the tier set builders.
   *
   * Don't use for: a match's score or margin (the game results reads); whether a row is seated at
   * all (use `seatedFieldRows`).
   */
  knockedOutBefore(sportEventId: string, earlierSeasonSlotIds: ReadonlySet<string>): Promise<Set<string>>;
  /**
   * How many games each of these events has, by the event's id, counted by the database; an event
   * with no game counts 0. What an email says of an event ("16 games"). One statement however
   * many events. Called by the contest notices.
   *
   * Don't use for: the games a member has picked or still owes (a pick window's question).
   */
  gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>>;
  /**
   * The event's games that will not be played in their slot, each with its slot and why its picks
   * are void (`gamePickVoidReasonOf`, #2016): postponed by the feed, or its every Game moved to
   * another slot. Usually none, and no other game is read. Called by the prediction service, to
   * void the picks on them and to reopen the weeks a void left short.
   *
   * Don't use for: the games an entry can pick (`contestPickedGames` over `slotSchedules`); the
   * slot a game moved to (use `movedToSlots`); the Games a contest closed at (use `openingGamesOff`).
   */
  gamesOutOfSlot(sportEventId: string): Promise<GameOutOfSlot[]>;
  /**
   * Why the Games the event's named Season slots closed at, those whose lock is `locksAt`, are not
   * played there (`gamesOffReasonOf`, #3440): null while any of them still is, and when no Game holds
   * that lock (one a root admin set, or a golf round's). Only those Games are read. Called by the
   * contests module with the contest's own lock, for the word beside "Entries closed".
   *
   * Don't use for: a squares contest, which closes at its own Game (use `namedGamesOff`); which of
   * the event's games are off (use `gamesOutOfSlot`).
   */
  openingGamesOff(sportEventId: string, seasonSlotIds: readonly string[], locksAt: Date): Promise<PredictionVoidReason | null>;
  /**
   * Why the named Games are not played in their slot (`gamesOffReasonOf`, #3440): null while any
   * still is. The ids come from the caller's own rows. Called by the contests module, with the one
   * Game a squares contest closed at.
   *
   * Don't use for: the Games a slot closed at (use `openingGamesOff`).
   */
  namedGamesOff(gameIds: readonly string[]): Promise<PredictionVoidReason | null>;
  /**
   * The event's Games a squares contest can be played on now (#711, #2050), each with its match,
   * the default first: the final's Games, then the soonest to lock. No score is read: that a Game
   * has none is the database's check. Called by the squares games route.
   *
   * Don't use for: whether one named Game is among them (use `squaresGameSlot`); only when the next
   * one locks (use `nextSquaresLocks`); the Game a squares contest is already on (use `gameLocks`,
   * or the results reads).
   */
  squaresGameChoices(sportEventId: string, now: Date): Promise<SquaresGameChoice[]>;
  /**
   * The Season slot a named Game is played in, or null when the Game is not one of these events'
   * `squaresGameChoices` now. One statement however many events. Called by Create contest, which
   * accepts only such a Game and covers its slot.
   *
   * Don't use for: the Games to choose from (use `squaresGameChoices`); the slot of any other Game.
   */
  squaresGameSlot(sportEventIds: readonly string[], gameId: string, now: Date): Promise<string | null>;
  /**
   * When the soonest of each event's `squaresGameChoices` locks, by event id; an event with no such
   * Game is not in the answer. One statement however many events. Called by the contest management
   * module, for when a squares contest set up on an event now would close.
   *
   * Don't use for: the Games themselves (use `squaresGameChoices`); a contest's own Game's lock (use
   * `gameLocks`).
   */
  nextSquaresLocks(sportEventIds: readonly string[], now: Date): Promise<Map<string, Date>>;
  /**
   * When the last result of a round of the event went in: the latest completion among its completed
   * matches' Games, or null when none completed (every match cancelled). Called by the standings
   * emails, for the last finished round of a bracket under way.
   *
   * Don't use for: whether the round is finished (`lastFinishedMatchRound` over `eventShapes`).
   */
  roundCompletedAt(sportEventId: string, roundNumber: number): Promise<Date | null>;
  /**
   * Which of these events' named Season slots have their matchups known (#4103), by Season slot id:
   * the slot has a match not cancelled, and every side of each such match has its team. The database
   * answers it, so no match is loaded. Called by the contests module's slot pick windows
   * and the "picks are open" notice, with the slots whose picks have not closed (`slotPickWindow`).
   *
   * Don't use for: the matchups themselves (use `slotShapes`); whether a field contest's slot still
   * waits on a team (`isSlotFieldDecided`: a slot with no match waits on nothing); a slot played as
   * a field, which has no matchups and is never answered.
   */
  slotsWithMatchupsKnown(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * These events' matches in the named Season slots as their shape, for a rule over those slots'
   * matchups (whether a field contest's slot still waits on a team, where a play-in sends its teams): each event's in round and match-number
   * order, with no Game in them. One statement however many events and slots. Called by the event
   * lifecycle's and Create contest's field-decided checks, with the slots contests start on; and by
   * the seat service, with a play-in slot and the slots its links send teams to.
   *
   * Don't use for: a question this reader already answers (`seatedFieldRows`, `knockedOutBefore`,
   * `gameCounts`, `slotsWithMatchupsKnown`); a whole event's matchups (use `eventShapes`); a Game's lock (use `gameLocks`); a
   * whole event's Game times or statuses (use `gameSchedules`); a score (the game results reads).
   */
  slotShapes(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * Every match of these events with its Games as they are scheduled (kickoff, lock, status,
   * moved-to, and where each side plays), each event's in round and match-number order. One
   * statement however many events. Called by the feed's placement of an event's games, which reads
   * every matchup and every Game's kickoff, by the prediction service for the two pick screens
   * that list every game of an event (a bracket's and a setup's preview), and by the event's games
   * route (`getEventSchedule`).
   *
   * Don't use for: a rule that reads no Game (a whole event's matchups: use `eventShapes`;
   * `slotShapes` for named slots); one Game's lock (use
   * `gameLocks`); a pick window (`slotsWithMatchupsKnown` with `gameLocks`); a score (the game
   * results reads).
   */
  gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * The provider's id of each of the event's Games that holds one: which feed game each Game is.
   * Called by the feed's placement of an event's games, which matches the feed's games to the stored
   * ones by it.
   *
   * Don't use for: an id some other event's Game holds (use `providerIdsHeldElsewhere`); the Game a
   * webhook or a score names (the score writer's own read); the Games themselves (`gameSchedules`).
   */
  gameProviderIds(sportEventId: string, providerCode: ProviderCode): Promise<GameProviderId[]>;
  /**
   * Which of these provider game ids another event of the league holds: a game the feed moved here,
   * which the score sync settles, so its id is not written on this event's Game. Called by the feed's
   * placement of an event's games, with the ids it lists that no Game of the event holds. No ids,
   * no read.
   *
   * Don't use for: this event's own Games' ids (use `gameProviderIds`); which Game holds an id (the
   * score writer's own read).
   */
  providerIdsHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Which of these events' named Season slots still have a game a weekly pick can stand on to lock
   * after `now` (#4110), by the slot's id. One statement however many events and slots. Called by
   * the contests module, for whether a slot whose games lock one by one still takes a pick: on an
   * entry's slots, and for whether a contest's picking is over.
   *
   * Don't use for: when a slot starts to lock (its own `locksAt`); one Game's lock (use
   * `gameLocks`); the slot's games (use `slotSchedules`).
   */
  slotsStillToLock(sportEventIds: readonly string[], seasonSlotIds: readonly string[], now: Date): Promise<ReadonlySet<string>>;
  /**
   * When each of the named Games locks, and whose Game it is; a Game that is not found is left out.
   * The ids come from the caller's own rows. Called by the contests module's `readCutoffLocks`, with
   * the Games squares contests close at: for their pick windows, their go-live, Create contest's
   * timings, the entry receipt, and the notices and reminders that say when picks close.
   *
   * Don't use for: when a Game kicks off (use `gameTimes`); every Game time of an event (use
   * `gameSchedules`); a Game's result (the game results reads).
   */
  gameLocks(gameIds: readonly string[]): Promise<GameLock[]>;
  /**
   * When each of the named Games locks and when it kicks off (`gameKickoffOf`: Game 1's is its
   * match's), and whose Game it is; a Game that is not found is left out. One statement however many
   * ids. Called by the contests module's `findContestTimes`, with the Game each squares contest is
   * on, for the lists and pages that show both "Locks" and "First game".
   *
   * Don't use for: a lock alone (use `gameLocks`, which reads no match); a Game's status or sides
   * (use `scheduledGames`); a score (the game results reads).
   */
  gameTimes(gameIds: readonly string[]): Promise<GameTimes[]>;
  /**
   * The named Games as they are scheduled (kickoff, status, where each side plays), in id order,
   * each with its match's shape: no score. The ids come from the caller's own row, or its route. One
   * statement however many ids. Called by a root admin's kickoff and status entries, for the one
   * Game entered, by the overrides of a Game's kickoff, status or player stat (#4052), and by the
   * contest status check, for the lock and kickoff of a squares contest's own Game (#4095).
   *
   * Don't use for: a lock alone (use `gameLocks`); every Game of a match (use `matchSchedules`); a
   * score (`GameResultsReads.gameResults`).
   */
  scheduledGames(gameIds: readonly string[]): Promise<NamedScheduledGame[]>;
  /**
   * The head-to-head match at one place of an event (its round and number in it) as its shape; null
   * when there is none. Called by the bracket service for the one match whose spread is set (#4052).
   *
   * Don't use for: a match whose id the caller holds; a whole event's matches (use `eventShapes`).
   */
  shapeAtPlace(sportEventId: string, place: MatchPlace): Promise<SportEventRoundMatchStructure | null>;
  /**
   * Each of these events' head-to-head matches as their shape, rounds, sides and advancement, in
   * round and match-number order: no Game, no score and no slot team. For a rule over an event's
   * whole bracket, which is itself a rule over the rows (the bracket and knockout checks Create
   * contest and the commissioner notices make, adding rounds, what holds up a release, which round
   * is finished). One statement however many events. Called by the contest management module's event
   * checks, by the bracket service's release check, by the standings emails for a bracket's last
   * finished round, and by the contests module where who won is all a score needs (#4052): a team's
   * points on a roster board or at settlement, and a bracket's picks.
   *
   * Don't use for: named slots' matchups (use `slotShapes`); a count (use `gameCounts`); a Game's
   * lock (use `gameLocks`); the slots' teams too (use `matchStructures`); a score (the
   * game results reads).
   */
  eventShapes(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * These events' matches in the named Season slots with their Games as they are scheduled (kickoff,
   * status, moved-to and where each side plays), each event's in round and match-number order: no
   * score. One statement however many events and slots. Called by the pick'em board, for the games of
   * its current week once that week has settled (#4052); by the prediction service, for a week's pick
   * sheet; by the entry reminders, for the games a draft still owes picks on; and by the survivor
   * weeks still open, for whether an entry can change its picks (`entrySlotRefusals`, `openPickSlots`).
   *
   * Don't use for: a rule that reads no Game (use `slotShapes`); whole events (use `gameSchedules`);
   * the games of named picks (use `matchSchedules`); a week being played, whose scores show
   * (`GameResultsReads.slotResults`).
   */
  slotSchedules(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * The named matches with their Games as they are scheduled, in id order: no score. The ids come
   * from the caller's own pick rows. One statement however many matches. Called by the survivor
   * board, for the opponent and home or away of each pick it shows of a settled week (#4052).
   *
   * Don't use for: every game of a week (use `slotSchedules`); ids gathered by walking an event; a
   * score (the game results reads).
   */
  matchSchedules(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
  /**
   * One match with its Games as they are scheduled; a match that is gone is an error, since the
   * caller holds its id. Called by a root admin's edits of a match, whose answer is the one match changed.
   *
   * Don't use for: several matches (use `matchSchedules`); a Game's score (`GameResultsReads.eventGameResult`).
   */
  matchSchedule(sportEventRoundMatchId: string): Promise<SportEventRoundMatchSchedule>;
  /**
   * Each of these events' matches as their shape, with the teams seated in each of its Season
   * slots (#3953). One statement however many events. Called by the contest management module's event
   * checks, for the offerings Create contest lists, which name a slot's teams.
   *
   * Don't use for: the matches alone (use `eventShapes`, or `slotShapes` for named slots), since the
   * slots' teams join every side to its team's name.
   */
  matchStructures(sportEventIds: readonly string[]): Promise<EventMatchStructures>;
  /**
   * What each of these events' weeks offers a contest picked week by week (#3851, #3956): its games
   * by slot definition, those of them with no spread, and its opening round's undecided ones,
   * counted by the database. Called by the contest management module, for whether Create contest
   * takes a survivor or pick'em setup on an event.
   *
   * Don't use for: a number of games to show (use `gameCounts`); the matches themselves (use
   * `eventShapes`).
   */
  weekGameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGames>>;
  /**
   * The slot each of these moved matches is now played in (#2016), by the moved match's id; one not
   * moved is left out. The ids come from the caller's own void picks. Called by the prediction
   * service, for the words on a voided pick.
   *
   * Don't use for: which of an event's games moved (use `gamesOutOfSlot`).
   */
  movedToSlots(sportEventRoundMatchIds: readonly string[]): Promise<Map<string, SportEventRoundSlot>>;
  /**
   * The reads a contest's leaderboard makes, for one fan-out over many contests' leaderboards
   * (#1315): the same questions asked together are read together, in one statement each however many
   * contests, and each asker gets its own events' or slots' matches. Build one for a fan-out and
   * let it go with it.
   *
   * Don't use for: one contest's leaderboard, or settling one (use the reads themselves).
   */
  batchedForLeaderboards(): LeaderboardGamesReads;
}

/** What a contest's leaderboard asks of its events' games: shapes and schedules, never a score. */
export type LeaderboardGamesReads = Pick<EventGamesReads, 'eventShapes' | 'slotShapes' | 'slotSchedules' | 'matchSchedules'>;

export interface EventGamesReaderDeps {
  matches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'findSlotsWithMatchupsKnown' | 'findPostponedOrMoved' | 'findGamesLockingAt' | 'findGamesInSlot' | 'findSquaresGames' | 'findSquaresGameSlot' | 'findNextSquaresLocks' | 'findSlotsStillToLock' | 'findRoundCompletedAt' | 'findSeatedFieldRowIds' | 'findShapesInSeasonSlots' | 'findShapesBySportEvents' | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSchedulesByMatchIds' | 'findGameLocks' | 'findGameTimes' | 'findScheduledGames' | 'findShapeAtPlace' | 'findStructuresBySportEvents' | 'countWeekGamesBySportEvents' | 'findMovedToSlots'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsBySportEvent' | 'findProviderIdsHeldElsewhere'>;
}

export class EventGamesReader implements EventGamesReads {
  constructor(private readonly deps: EventGamesReaderDeps) {}

  async seatedFieldRows(sportEventId: string, fieldRowIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set(await this.deps.matches.findSeatedFieldRowIds(sportEventId, fieldRowIds));
  }

  async knockedOutBefore(sportEventId: string, earlierSeasonSlotIds: ReadonlySet<string>): Promise<Set<string>> {
    return knockedOutBefore(await this.slotShapes([sportEventId], [...earlierSeasonSlotIds]), earlierSeasonSlotIds);
  }

  async gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>> {
    const counted = new Map((await this.deps.matches.countBySportEvents(sportEventIds)).map((count) => [count.sportEventId, count.matches]));
    return new Map(sportEventIds.map((sportEventId) => [sportEventId, { games: counted.get(sportEventId) ?? 0 }]));
  }

  async gamesOutOfSlot(sportEventId: string): Promise<GameOutOfSlot[]> {
    return (await this.deps.matches.findPostponedOrMoved(sportEventId)).flatMap((match) => {
      const reason = gamePickVoidReasonOf(match);
      return reason === null ? [] : [{ sportEventRoundMatchId: match.id, seasonSlotId: match.seasonSlotId, reason }];
    });
  }

  async openingGamesOff(sportEventId: string, seasonSlotIds: readonly string[], locksAt: Date): Promise<PredictionVoidReason | null> {
    return gamesOffReasonOf(await this.deps.matches.findGamesLockingAt(sportEventId, seasonSlotIds, locksAt));
  }

  async namedGamesOff(gameIds: readonly string[]): Promise<PredictionVoidReason | null> {
    return gamesOffReasonOf(await this.deps.matches.findGamesInSlot(gameIds));
  }

  async squaresGameChoices(sportEventId: string, now: Date): Promise<SquaresGameChoice[]> {
    return inSquaresChoiceOrder(await this.deps.matches.findSquaresGames(sportEventId, now));
  }

  async squaresGameSlot(sportEventIds: readonly string[], gameId: string, now: Date): Promise<string | null> {
    return this.deps.matches.findSquaresGameSlot(sportEventIds, gameId, now);
  }

  async nextSquaresLocks(sportEventIds: readonly string[], now: Date): Promise<Map<string, Date>> {
    return new Map((await this.deps.matches.findNextSquaresLocks(sportEventIds, now)).map((next) => [next.sportEventId, next.locksAt]));
  }

  async slotsStillToLock(sportEventIds: readonly string[], seasonSlotIds: readonly string[], now: Date): Promise<Set<string>> {
    return new Set(await this.deps.matches.findSlotsStillToLock(sportEventIds, seasonSlotIds, now));
  }

  async roundCompletedAt(sportEventId: string, roundNumber: number): Promise<Date | null> {
    return this.deps.matches.findRoundCompletedAt(sportEventId, roundNumber);
  }

  async slotsWithMatchupsKnown(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set(await this.deps.matches.findSlotsWithMatchupsKnown(sportEventIds, seasonSlotIds));
  }

  async slotShapes(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    return this.deps.matches.findShapesInSeasonSlots(sportEventIds, seasonSlotIds);
  }

  async gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    return this.deps.matches.findSchedulesBySportEvents(sportEventIds);
  }

  async gameProviderIds(sportEventId: string, providerCode: ProviderCode): Promise<GameProviderId[]> {
    return this.deps.games.findProviderIdsBySportEvent(sportEventId, providerCode);
  }

  async providerIdsHeldElsewhere(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set(externalIds.length === 0 ? [] : await this.deps.games.findProviderIdsHeldElsewhere(sportEventId, providerCode, externalIds));
  }

  async gameLocks(gameIds: readonly string[]): Promise<GameLock[]> {
    return this.deps.matches.findGameLocks(gameIds);
  }

  async gameTimes(gameIds: readonly string[]): Promise<GameTimes[]> {
    return this.deps.matches.findGameTimes(gameIds);
  }

  async scheduledGames(gameIds: readonly string[]): Promise<NamedScheduledGame[]> {
    return this.deps.matches.findScheduledGames(gameIds);
  }

  async shapeAtPlace(sportEventId: string, place: MatchPlace): Promise<SportEventRoundMatchStructure | null> {
    return this.deps.matches.findShapeAtPlace(sportEventId, place);
  }

  async eventShapes(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    return this.deps.matches.findShapesBySportEvents(sportEventIds);
  }

  async slotSchedules(sportEventIds: readonly string[], seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    return this.deps.matches.findSchedulesInSeasonSlots(sportEventIds, seasonSlotIds);
  }

  async matchSchedules(sportEventRoundMatchIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    return this.deps.matches.findSchedulesByMatchIds(sportEventRoundMatchIds);
  }

  async matchSchedule(sportEventRoundMatchId: string): Promise<SportEventRoundMatchSchedule> {
    const match = atMostOne(await this.matchSchedules([sportEventRoundMatchId]), 'a named match');
    if (match === undefined) throw new Error(`Match ${sportEventRoundMatchId} was not found.`);
    return match;
  }

  async matchStructures(sportEventIds: readonly string[]): Promise<EventMatchStructures> {
    return this.deps.matches.findStructuresBySportEvents(sportEventIds);
  }

  async weekGameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGames>> {
    return this.deps.matches.countWeekGamesBySportEvents(sportEventIds);
  }

  async movedToSlots(sportEventRoundMatchIds: readonly string[]): Promise<Map<string, SportEventRoundSlot>> {
    return this.deps.matches.findMovedToSlots(sportEventRoundMatchIds);
  }

  batchedForLeaderboards(): LeaderboardGamesReads {
    const events = new BatchedRead(async (asks: readonly (readonly string[])[]) => {
      const matches = await this.eventShapes([...new Set(asks.flat())]);
      return asks.map((sportEventIds) => matches.filter((match) => sportEventIds.includes(match.sportEventId)));
    });
    const shapes = batchedBySlot((sportEventIds, seasonSlotIds) => this.slotShapes(sportEventIds, seasonSlotIds));
    const schedules = batchedBySlot((sportEventIds, seasonSlotIds) => this.slotSchedules(sportEventIds, seasonSlotIds));
    const named = batchedByIds((ids) => this.matchSchedules(ids), (match) => match.id);
    return {
      eventShapes: (sportEventIds) => events.load(sportEventIds),
      slotShapes: (sportEventIds, seasonSlotIds) => shapes.load({ sportEventIds, seasonSlotIds }),
      slotSchedules: (sportEventIds, seasonSlotIds) => schedules.load({ sportEventIds, seasonSlotIds }),
      matchSchedules: (sportEventRoundMatchIds) => named.load(sportEventRoundMatchIds),
    };
  }
}

/** One read of the matches of every event and slot asked for together, each asker given those of its own events in its own slots, in the read's order. */
function batchedBySlot<Match extends Pick<SportEventRoundMatchStructure, 'sportEventId' | 'slot'>>(
  readMany: (sportEventIds: readonly string[], seasonSlotIds: readonly string[]) => Promise<Match[]>,
): BatchedRead<{ sportEventIds: readonly string[]; seasonSlotIds: readonly string[] }, Match[]> {
  return new BatchedRead(async (asks) => {
    const matches = await readMany([...new Set(asks.flatMap((ask) => ask.sportEventIds))], [...new Set(asks.flatMap((ask) => ask.seasonSlotIds))]);
    return asks.map((ask) => matches.filter((match) => ask.sportEventIds.includes(match.sportEventId) && ask.seasonSlotIds.includes(match.slot.seasonSlotId)));
  });
}

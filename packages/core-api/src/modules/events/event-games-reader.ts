/**
 * An event's games as the rest of the app asks about them (#3964): who is seated and who is out,
 * how many games there are, and when each Game kicks off and locks. A Game, its sides, its
 * schedule and its lock are facts of the event, so this reader owns the questions about them and
 * holds the match repository. It is where every such question moves: until #3964's last slice,
 * other services still read an event's matches themselves through the reads being retired.
 *
 * Each method is one question and answers it from a read of no more than the question names: a
 * count is counted by the database, a check of known field rows reads those rows' sides, a rule
 * over named slots reads those slots' matches. It hands out typed match rows only where the caller
 * is itself a rule over them (`slotShapes` for a rule over named slots' matchups, `gameSchedules`
 * for a rule over matchups and game times together), and then at the depth the rule reads.
 * Nothing here reads a score: a Game's result is asked of the results reads, one event at a time
 * (`rules/architecture-rules.md` §5 *One function per question* and *Every data call says what
 * it is for*).
 */

import type { GameLock, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { knockedOutBefore, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';

/** How many games an event has. */
export interface EventGameCount {
  /** Its head-to-head games: a single game counts once, and so does a best-of series or a tie over legs. */
  games: number;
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
   * Don't use for: the games a member has picked or still owes (a pick window's question); games
   * played or left to play (a count by status, to be added beside this one).
   */
  gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>>;
  /**
   * One event's matches in the named Season slots as their shape, for a rule over those slots'
   * matchups (whether every team of a slot is known): in round and match-number order, with no
   * Game in them. Called by the event lifecycle's field-decided check, with the slots its draft
   * contests start on.
   *
   * Don't use for: a question this reader already answers (`seatedFieldRows`, `knockedOutBefore`,
   * `gameCounts`); anything about a Game's time or status (use `gameLocks` or `gameSchedules`); a
   * score (the game results reads).
   */
  slotShapes(sportEventId: string, seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * When each of the named Games locks; a Game that is not found is left out. The ids come from
   * the caller's own rows. Called by the event lifecycle's go-live, with the Games its squares
   * contests close at.
   *
   * Don't use for: every Game time of an event, or matchups with their times (use
   * `gameSchedules`); a Game's result (the game results reads).
   */
  gameLocks(gameIds: readonly string[]): Promise<GameLock[]>;
  /**
   * Each event's matches with their sides, status and their Games' kickoff, lock, status and home
   * or away, for a rule that reads matchups and game times together (a pick window: whether a
   * slot's matchups are known, and when it closes): each event's in round and match-number order,
   * with no score in them. One read however many events. Called by the contests module's pick
   * windows.
   *
   * Don't use for: one Game's lock (use `gameLocks`); a check that reads no Game (use
   * `slotShapes`); a score, a winner's margin or a period score (the game results reads, one
   * event at a time).
   */
  gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
}

export interface EventGamesReaderDeps {
  matches: Pick<SportEventRoundMatchRepository, 'countBySportEvents' | 'findSeatedFieldRowIds' | 'findShapesInSeasonSlots' | 'findGameLocks' | 'findSchedulesBySportEvents'>;
}

export class EventGamesReader implements EventGamesReads {
  constructor(private readonly deps: EventGamesReaderDeps) {}

  async seatedFieldRows(sportEventId: string, fieldRowIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set(await this.deps.matches.findSeatedFieldRowIds(sportEventId, fieldRowIds));
  }

  async knockedOutBefore(sportEventId: string, earlierSeasonSlotIds: ReadonlySet<string>): Promise<Set<string>> {
    return knockedOutBefore(await this.slotShapes(sportEventId, [...earlierSeasonSlotIds]), earlierSeasonSlotIds);
  }

  async gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>> {
    const counted = new Map((await this.deps.matches.countBySportEvents(sportEventIds)).map((count) => [count.sportEventId, count.matches]));
    return new Map(sportEventIds.map((sportEventId) => [sportEventId, { games: counted.get(sportEventId) ?? 0 }]));
  }

  async slotShapes(sportEventId: string, seasonSlotIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    return this.deps.matches.findShapesInSeasonSlots(sportEventId, seasonSlotIds);
  }

  async gameLocks(gameIds: readonly string[]): Promise<GameLock[]> {
    return this.deps.matches.findGameLocks(gameIds);
  }

  async gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    return this.deps.matches.findSchedulesBySportEvents(sportEventIds);
  }
}

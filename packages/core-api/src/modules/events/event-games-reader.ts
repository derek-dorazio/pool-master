/**
 * An event's games as the rest of the app asks about them (#3964): who is seated and who is out,
 * how many games there are, and when each Game kicks off and locks. A Game, its sides, its
 * schedule and its lock are facts of the event, so this reader owns the questions about them and
 * holds the match repository; no other service reads an event's matches for a shape or a schedule.
 *
 * Each method is one question and answers it: a set of field rows, a count. It hands out typed
 * match rows only where the caller is itself a rule over games (`bracketShapes` for a rule over
 * the bracket, `gameSchedules` for a rule over game times), and then at the depth the rule reads.
 * Nothing here reads a score: a Game's result is asked of the results reads, one event at a time
 * (`rules/architecture-rules.md` §5 *One function per question*).
 */

import type { SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { knockedOutBefore, matchParticipantIds, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';

/** How many games an event has. */
export interface EventGameCount {
  /** Its head-to-head games: a single game counts once, and so does a best-of series or a tie over legs. */
  games: number;
}

export interface EventGamesReads {
  /**
   * The field rows seated in the event's games: every team on a side of one of its head-to-head
   * matches. What says a field row is in the bracket, so it cannot be removed or dropped from the
   * field. Empty for an event with no match, or none with a team yet. Called by the field's
   * remove and drop rules.
   *
   * Don't use for: who is still in the event (use `knockedOutBefore`); the field itself, seated
   * or not (the field rows are the participant service's).
   */
  seatedFieldRows(sportEventId: string): Promise<ReadonlySet<string>>;
  /**
   * The teams (field row ids) out of the event before a slot (`knockedOutBefore`): each that lost a
   * decided match played in one of `earlierSeasonSlotIds`, the event's slots before it in play
   * order. What a later slot's tier set leaves out. Called by the tier set builders.
   *
   * Don't use for: a match's score or margin (the game results reads); who is seated at all (use
   * `seatedFieldRows`).
   */
  knockedOutBefore(sportEventId: string, earlierSeasonSlotIds: ReadonlySet<string>): Promise<Set<string>>;
  /**
   * How many games each of these events has, by the event's id; an event with no game counts 0.
   * What an email says of an event ("16 games"). One read however many events. Called by the
   * contest notices.
   *
   * Don't use for: the games a member has picked or still owes (a pick window's question); games
   * played or left to play (that reads game statuses: `gameSchedules`).
   */
  gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>>;
  /**
   * Each event's matches as their shape, for a rule over the bracket itself (whether every team of
   * a slot is known, whether the games form a bracket): each event's in round and match-number
   * order, with no Game in them. One read however many events. Called by the event lifecycle's
   * field-decided check.
   *
   * Don't use for: a question this reader already answers (`seatedFieldRows`, `knockedOutBefore`,
   * `gameCounts`); anything about a Game's time or status (use `gameSchedules`); a score (the game
   * results reads).
   */
  bracketShapes(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /**
   * Each event's matches with their Games' kickoff, lock, status and home or away, for a rule over
   * game times (a pick window, a contest going live at its Game's lock): each event's in round and
   * match-number order, with no score in them. One read however many events. Called by the event
   * lifecycle's go-live at a Game's lock.
   *
   * Don't use for: a score, a winner's margin or a period score (the game results reads, one
   * event at a time); a check that reads no Game (use `bracketShapes`).
   */
  gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]>;
}

export interface EventGamesReaderDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findStructuresBySportEvents' | 'findSchedulesBySportEvents'>;
}

export class EventGamesReader implements EventGamesReads {
  constructor(private readonly deps: EventGamesReaderDeps) {}

  async seatedFieldRows(sportEventId: string): Promise<ReadonlySet<string>> {
    return new Set((await this.bracketShapes([sportEventId])).flatMap(matchParticipantIds));
  }

  async knockedOutBefore(sportEventId: string, earlierSeasonSlotIds: ReadonlySet<string>): Promise<Set<string>> {
    return knockedOutBefore(await this.bracketShapes([sportEventId]), earlierSeasonSlotIds);
  }

  async gameCounts(sportEventIds: readonly string[]): Promise<Map<string, EventGameCount>> {
    const shapes = await this.bracketShapes(sportEventIds);
    return new Map(sportEventIds.map((sportEventId) => [sportEventId, { games: shapes.filter((match) => match.sportEventId === sportEventId).length }]));
  }

  async bracketShapes(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]> {
    return (await this.deps.matches.findStructuresBySportEvents(sportEventIds)).matches;
  }

  async gameSchedules(sportEventIds: readonly string[]): Promise<SportEventRoundMatchSchedule[]> {
    return this.deps.matches.findSchedulesBySportEvents(sportEventIds);
  }
}

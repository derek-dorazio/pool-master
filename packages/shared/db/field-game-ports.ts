/**
 * Repository port for the results of an event's FIELD Games (#622, #2008): a race or a golf
 * round. Each round of the event holds one FIELD Match with every competitor in it as a side and
 * one Game, and a competitor's result in the round is its side result there. The Game's status is
 * the round's: a race is official once it is COMPLETED, a golf round once every golfer in it has
 * finished. A write puts the side results, the Games' statuses and each competitor's core
 * standing down together, all or none, so a reader never sees a result without the place it gives.
 */

import type { BackgroundJobRequest, EnterableFactsWrite, GameSideStatus, MatchStatus, ParticipantStandingStatus } from '../domain';

/** One competitor's result in one FIELD Game, every value exactly as the feed or the admin sent it. */
export interface FieldSideWrite {
  sportEventParticipantId: string;
  /** A golfer's strokes; null where the family keeps no score (a race). */
  score: number | null;
  scoreToPar: number | null;
  /** Holes thru; the Game's full count once the side has finished. */
  periodsCompleted: number | null;
  position: number | null;
  startPosition: number | null;
  /** Null while the side is still playing. */
  status: GameSideStatus | null;
}

/** One competitor's result as stored, with its round and its Game's status. */
export interface FieldSideResult extends FieldSideWrite {
  /** The side result's own id: what an override of the round is keyed by (#3284). */
  sideResultId: string;
  /** The round's FIELD Game, and the competitor's side in it: where an override of the round is (#3284). */
  gameId: string;
  sideNumber: number;
  roundNumber: number;
  /** The Season slot the round is played in: what a change to the round leaves settled behind (18.B). */
  seasonSlotId: string;
  gameStatus: MatchStatus;
  /** When the round's Game was completed; null while it is not. */
  gameCompletedAt: Date | null;
  updatedAt: Date;
}

/** One round's FIELD Game: its status, and the sides it names. */
export interface FieldGameWrite {
  roundNumber: number;
  status: MatchStatus;
  /** When the Game was completed; null while it is not. */
  completedAt: Date | null;
  /** Created or replaced, one per competitor named; a competitor not named keeps its side and result. */
  sides: readonly FieldSideWrite[];
}

/** A competitor's core standing in the event, written from its results. */
export interface FieldStandingWrite {
  sportEventParticipantId: string;
  /** 1 is best; a tie shares a place. Null for a competitor that is unranked. */
  position: number | null;
  displayPosition: string | null;
  status: ParticipantStandingStatus;
  asOf: Date;
  total: number | null;
  scoreToPar: number | null;
}

/** A competitor's core standing as stored. */
export interface FieldStanding extends Omit<FieldStandingWrite, 'asOf'> {
  id: string;
  asOf: Date | null;
  /** When the standing was first written: a rewrite keeps it. */
  createdAt: Date;
}

/**
 * A competitor's side result as a results write left it (#3731): a free row is deleted and inserted
 * again with a new id, and only a row an override holds keeps its id, so the id is answered by the
 * write rather than read again.
 */
export interface FieldSideResultWritten {
  roundNumber: number;
  sportEventParticipantId: string;
  sideResultId: string;
}

/** What `applyResults` wrote that its caller names afterwards: each named competitor's side result, in no order. */
export interface FieldResultsWritten {
  sideResults: readonly FieldSideResultWritten[];
}

export interface FieldResultsApply {
  games: readonly FieldGameWrite[];
  /** Created or replaced, one per competitor named. */
  standings: readonly FieldStandingWrite[];
  /**
   * The event's standings as the writer read them, under the event's lock in this unit of work
   * (`findStandings`): the write keeps what each leaves alone from them and reads none again.
   */
  standingsBefore: readonly FieldStanding[];
  /** Background jobs the results cause (#1466), written with them. */
  jobs?: readonly BackgroundJobRequest[];
  /** The moment of the write (#3082): a side it adds takes it as the time its competitor was set. */
  writtenAt: Date;
  /**
   * When the provider's feed called the event's play final (a golf tournament's FINAL, #2013):
   * written to each of its slots that has no such time yet. Absent while the feed has not.
   */
  feedFinalAt?: Date;
  /**
   * The provider's feed called the event's play off (a golf tournament cancelled or abandoned,
   * 18.A): after the games above are written, each of its rounds' FIELD Matches and Games not yet
   * COMPLETED or CANCELLED is CANCELLED, and a round with none yet, never played, gets its FIELD
   * Match and Game CANCELLED.
   */
  cancelUnfinished?: boolean;
  /**
   * Who writes the results, and, for the feed, what the write does to the root admin overrides it
   * met (#3284): applied in the same transaction. Absent for a race, whose family has no override yet.
   */
  enterableFacts?: EnterableFactsWrite;
}

/** One of an event's rounds, as stroke-play scoring reads it (#3523). */
export interface FieldRound {
  sportEventId: string;
  roundNumber: number;
  /** The feed called the round off (#3359): its FIELD Match is CANCELLED. */
  calledOff: boolean;
}

/** One round's FIELD Game (#3700): the Game its call-off, and a correction of its status, are keyed by. */
export interface FieldRoundGame {
  sportEventId: string;
  roundNumber: number;
  gameId: string;
  status: MatchStatus;
  /** The Season slot the round is played in: what a change to the Game's status settles. */
  seasonSlotId: string;
}

export interface FieldGameRepository {
  /**
   * Every side result in the event's FIELD Games, by round then field row. Empty before the first.
   * Don't use for: named Games, such as an override of a round (`findResultsOfGames`).
   */
  findResults(sportEventId: string): Promise<FieldSideResult[]>;
  /**
   * The side results of these FIELD Games, of any events, in one read (#3284): what overrides of rounds read. None for no Games.
   * Don't use for: an event's whole results (`findResults`).
   */
  findResultsOfGames(gameIds: readonly string[]): Promise<FieldSideResult[]>;
  /**
   * Every standing in the event, by field row.
   * Don't use for: named field rows, such as an override of a place (`findStandingsOfRows`).
   */
  findStandings(sportEventId: string): Promise<FieldStanding[]>;
  /**
   * The standings of these field rows, of any events, in one read (#3284): what overrides of a
   * field row's place read. A row with no standing yet has none in the answer; none for no rows.
   * Don't use for: an event's whole standings (`findStandings`).
   */
  findStandingsOfRows(sportEventParticipantIds: readonly string[]): Promise<FieldStanding[]>;
  /** Whether the feed's final call is already recorded on the event's slots (`FieldResultsApply.feedFinalAt`, #2013). */
  hasFeedFinal(sportEventId: string): Promise<boolean>;
  /**
   * Whether any of the event's rounds is still undecided: its FIELD Match is not COMPLETED or
   * CANCELLED, or it has none yet (18.A). A feed's call to cancel is news only while one is.
   */
  hasUndecidedRounds(sportEventId: string): Promise<boolean>;
  /**
   * The events' rounds (their Round rows, #2008), in one statement however many events, by event
   * then round (#3523): the rounds a stroke-play event is scored over. Each says whether the feed
   * called it off (#3359): its FIELD Match is CANCELLED (a call-off cancels every round not yet
   * decided, 18.A). A round the feed scores again after the call leaves CANCELLED with that write.
   * A bracket event's rounds are listed too, none called off: its matches are not FIELD.
   */
  findFieldRounds(sportEventIds: readonly string[]): Promise<FieldRound[]>;
  /**
   * Each of the events' rounds that has a FIELD Game, by event then round number (#3700): its Game 1,
   * the Game's status and the round's slot. A round never played has none until a result or a
   * call-off creates it. One statement however many events.
   */
  findRoundGames(sportEventIds: readonly string[]): Promise<FieldRoundGame[]>;
  /**
   * All or none, in one transaction and in a fixed number of statements however big the field: a
   * round's Match and Game are created with its first result, and a competitor new to a round gets
   * the round's next side number. A round the event does not have is an error. Answers the side
   * result of each competitor named, as written (#3731).
   */
  applyResults(sportEventId: string, apply: FieldResultsApply): Promise<FieldResultsWritten>;
}

import { MatchStatus, PredictionVoidReason } from '@poolmaster/contract';
import type { SportEventRoundMatchSchedule, SportEventRoundMatchScheduledGame } from './sport-catalog-types';
import type { PredictionVoid } from './types';
import { statusMoveTo, type AnyStatusMove, type StatusMove, type StatusMoves } from './status-moves';

/**
 * The declared status moves of a Match and of its Games (#3160), which share the status. It is the
 * feed's value, or a test event's entered one, replacing the last: the feed may correct any status
 * to any other (a final taken back, a postponed game played), so every status moves to every other.
 * `moveMatchStatus` and `moveGameStatus` in the core-api adapters are the one writers.
 */
export const MATCH_STATUS_MOVES = {
  [MatchStatus.SCHEDULED]: [MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.CANCELLED, MatchStatus.POSTPONED],
  [MatchStatus.IN_PROGRESS]: [MatchStatus.SCHEDULED, MatchStatus.COMPLETED, MatchStatus.CANCELLED, MatchStatus.POSTPONED],
  [MatchStatus.COMPLETED]: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.CANCELLED, MatchStatus.POSTPONED],
  [MatchStatus.CANCELLED]: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.POSTPONED],
  [MatchStatus.POSTPONED]: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.CANCELLED],
} as const satisfies StatusMoves<MatchStatus>;

/**
 * The statuses a root admin may enter as a Game's status (#3284), declared beside the moves they
 * take: only the one meaning the game will not be played. In progress and completed are never
 * entered: they follow from scores. Adding a status an admin may enter is one value here.
 */
export const ADMIN_ENTERED_GAME_STATUSES: readonly MatchStatus[] = [MatchStatus.CANCELLED];

/**
 * The statuses a single game's status owner writes for its feed (#3748): the feed calling a game
 * off, and the feed putting a game it no longer calls off back where it lists it, scheduled,
 * postponed or under way. A game's status is a fed fact, followed both ways unless a root admin's
 * correction holds it; completed follows from the feed's final, through the result writer.
 */
export const FEED_WRITTEN_GAME_STATUSES: readonly MatchStatus[] = [MatchStatus.CANCELLED, MatchStatus.SCHEDULED, MatchStatus.POSTPONED, MatchStatus.IN_PROGRESS];

/** The status a Match or Game is created in when nothing has been played: a bracket load, or a Game a sync adds. A feed's result row is created in the feed's status. */
export const MATCH_INITIAL_STATUS = MatchStatus.SCHEDULED;

/** A declared move of a Match's or Game's status: into `To`, or any declared move. */
export type MatchStatusMove<To extends MatchStatus = MatchStatus> = To extends MatchStatus
  ? ([To] extends [AnyStatusMove<typeof MATCH_STATUS_MOVES>['to']] ? StatusMove<typeof MATCH_STATUS_MOVES, To> : never)
  : never;

/**
 * Statuses of a game still to be played (#1791): SCHEDULED, and POSTPONED, which a game takes only
 * before it begins. Both lock its picks at its time, new or old, and neither has a score.
 */
export const UNPLAYED_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.SCHEDULED, MatchStatus.POSTPONED];

/**
 * The statuses a single game's status owner writes for a root admin (#3284): the cancel an admin
 * enters (`ADMIN_ENTERED_GAME_STATUSES`), and the status still to be played that a removed entry
 * puts back. Under way and completed follow from scores, never from a hand.
 */
export const ADMIN_WRITTEN_GAME_STATUSES: readonly MatchStatus[] = [...ADMIN_ENTERED_GAME_STATUSES, ...UNPLAYED_MATCH_STATUSES];

/** Whether a game is still to be played: scheduled, or postponed before it began. */
export function isMatchUnplayed(status: MatchStatus): boolean {
  return UNPLAYED_MATCH_STATUSES.includes(status);
}

/** Statuses of a Match that will not be played further: its result is in, or it was cancelled. */
export const DECIDED_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.COMPLETED, MatchStatus.CANCELLED];

/** Whether a Match will not be played further: its result is in, or it was cancelled. */
export function isMatchDecided(status: MatchStatus): boolean {
  return DECIDED_MATCH_STATUSES.includes(status);
}

/** Whether a Match or Game has its result. A cancelled one is not final: it was decided without one (`isMatchDecided`). */
export function isMatchFinal(status: MatchStatus): boolean {
  return status === MatchStatus.COMPLETED;
}

/** Statuses of a Match or Game still without its result: to be played, postponed or under way. A live status is written only over one of these. */
export const UNDECIDED_MATCH_STATUSES: readonly MatchStatus[] = Object.values(MatchStatus)
  .filter((status) => !isMatchDecided(status));

/**
 * Whether a Match or Game has begun: it is under way or its result is in, so it can hold a score. A
 * cancelled one has not, whatever was played of it: it counts for nothing.
 * Don't use for: whether its picks have locked, which its lock time says (`isLocked`).
 */
export function isMatchStarted(status: MatchStatus): boolean {
  return status === MatchStatus.IN_PROGRESS || status === MatchStatus.COMPLETED;
}

/**
 * Statuses of a weekly slot's match whose lock the slot does not wait for: cancelled, as it is not
 * played, or postponed, as it is not played in this slot.
 * Don't use for: whether a pick of the match is void (`gamePickVoidReasonOf`). A pick of a cancelled
 * game is not voided.
 * Don't use for: a bracket's games. A postponed one is still played, and its pick stands.
 */
export const NO_LOCK_WAIT_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.CANCELLED, MatchStatus.POSTPONED];

/**
 * Whether a field round is called off: its FIELD Match is CANCELLED (#3359). A called-off round
 * counts for nobody, strokes played in it included, in contest scoring and in the event's own
 * standing alike (#3529): the one rule both read.
 */
export function isRoundCalledOff(status: MatchStatus): boolean {
  return status === MatchStatus.CANCELLED;
}

/**
 * Whether a round of any event is called off by its Matches (#3679): it holds some, and every one
 * is called off (`isRoundCalledOff`). A field round's one FIELD Match decides it; a head-to-head
 * round is called off once each of its Games is. A round with no Match yet is still to be played.
 */
export function isRoundOfMatchesCalledOff(statuses: readonly MatchStatus[]): boolean {
  return statuses.length > 0 && statuses.every(isRoundCalledOff);
}

/**
 * Why a root admin's call-off of a round is refused (#3700), the code the entry refuses with: the
 * event's scoring family has no called-off round, or a head-to-head round played in series, whose
 * call-off is not supported yet (#3796); a head-to-head round with no Games; a round whose match
 * sends its winner on; a game of it played or under way; the round already
 * called off; the call-off its standing correction's removal writes; or an event whose championship
 * year takes no change any more (#4017).
 */
export const ROUND_CALL_OFF_REFUSALS = [
  'CHAMPIONSHIP_YEAR_CLOSED',
  'ROUND_CALL_OFF_NOT_SUPPORTED',
  'ROUND_HOLDS_NO_GAMES',
  'MATCH_IN_BRACKET',
  'MATCH_ALREADY_PLAYED',
  'ADMIN_OVERRIDE_SAME_AS_FEED',
  'ADMIN_OVERRIDE_REMOVE_TO_RESTORE',
] as const;
export type RoundCallOffRefusalCode = (typeof ROUND_CALL_OFF_REFUSALS)[number];

/**
 * Why picks on a game of a weekly pool are void (#2016), or null when they stand: the feed
 * postponed it (only on its POSTPONED, never on silence), or moved it to another slot, its every
 * Game played elsewhere now. A bracket's postponed game is still played, so a bracket voids nothing.
 */
export function gamePickVoidReasonOf(match: Pick<SportEventRoundMatchSchedule, 'status'> & { games: readonly Pick<SportEventRoundMatchScheduledGame, 'movedToGameId'>[] }): PredictionVoidReason | null {
  if (match.status === MatchStatus.POSTPONED) return PredictionVoidReason.GAME_POSTPONED;
  if (match.games.length > 0 && match.games.every((game) => game.movedToGameId !== null)) return PredictionVoidReason.GAME_MOVED;
  return null;
}

/** The picks that stand (#2016): a voided pick counts for nothing, and only a survivor season reads it. */
export function standingPicks<Pick extends { void: PredictionVoid | null }>(picks: readonly Pick[]): Pick[] {
  return picks.filter((pick) => pick.void === null);
}

/** The move of a Match's or Game's status to `to` from any status: a feed's value replacing the last. */
export function matchStatusMoveTo<To extends MatchStatus>(to: To): MatchStatusMove<To> {
  return statusMoveTo(MATCH_STATUS_MOVES, to) as MatchStatusMove<To>;
}

/**
 * The move of a Match's or Game's status to `to` from only the statuses given (a live status, which
 * a result already in stands against): every other status the table declares a move from is left out.
 */
export function matchStatusMoveFrom<To extends MatchStatus>(to: To, from: readonly MatchStatus[]): MatchStatusMove<To> {
  const move = matchStatusMoveTo(to);
  return { ...move, from: move.from.filter((status) => from.includes(status)) };
}

/**
 * Why a final's result cannot change its match (#3833), the checks the feed's batch and the
 * admin's single entry share (`resultRefusal`): its teams are not both known, its scores cannot be
 * saved, or a next match its winner or loser plays has a result or scores.
 */
export type ResultRefusalCode = 'MATCH_SIDES_NOT_SET' | 'MATCH_RESULT_INVALID' | 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED';

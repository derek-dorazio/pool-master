/**
 * A round called off by a root admin (#3700): the one seam a scoring family declares it through.
 * A family that has a notion of a called-off round in its feed path (a round whose Games are
 * CANCELLED, which scoring and the event's standing leave out, `isRoundCalledOff`) gives the one
 * owner that calls one off; a family whose feed path has none gives null, and the entry refuses it
 * with ROUND_CALL_OFF_NOT_SUPPORTED. The composition root builds the map, exhaustive over
 * `ScoringFamily`, so a family added to the enum fails the typecheck until it declares one; no
 * caller lists families or branches on one.
 */
import type { FactSource, MatchStatus, RoundCallOffRefusalCode, ScoringFamily } from '@poolmaster/shared/domain';

/** One Game of the round as the call-off reads it before its write. */
export interface RoundCallOffGame {
  /** The Game; null for a field round whose FIELD Game the call-off creates, CANCELLED, as the feed's call-off does. */
  gameId: string | null;
  /** Its status as it stands (a Game still to be created stands at its initial status). */
  status: MatchStatus;
}

/** Why a round cannot be called off: the code, its HTTP status and the message the entry refuses with. */
export interface RoundCallOffRefusal {
  code: RoundCallOffRefusalCode;
  status: number;
  message: string;
}

/** What calling the round off would cancel, or why it cannot be called off; read before the write, under the caller's lock. */
export type RoundCallOffPlan =
  | { refusal: RoundCallOffRefusal; games: null }
  | { refusal: null; games: readonly RoundCallOffGame[] };

/** A family's owner of a round's call-off: the one write the feed's own call-off of a round takes. */
export interface RoundCallOffOwner {
  /** The round's Games and their statuses, or the refusal; no write. Event-level refusals (no such event, not released) throw. */
  roundToCallOff(sportEventId: string, roundNumber: number): Promise<RoundCallOffPlan>;
  /**
   * Cancels every Game of the round not yet cancelled, in one write under the event's lock, refusing
   * as `roundToCallOff`; answers the Games it cancelled, created ones included.
   */
  callOffRound(sportEventId: string, roundNumber: number, source: FactSource, at: Date): Promise<{ gameIds: readonly string[] }>;
  /**
   * Writes one Game's status as a root admin's GAME_STATUS fact holds it: what a removed correction
   * writes back (`AdminOverrideFactAccess`), and a head-to-head game's own call-off. The family's
   * one writer of the status, so the removal of a round's call-off reaches the family that wrote it.
   */
  writeGameStatus(sportEventId: string, gameId: string, status: MatchStatus, source: FactSource, at: Date): Promise<unknown>;
}

/** Each scoring family's call-off owner, or null where its feed path has no called-off round. */
export type RoundCallOffOwners = Readonly<Record<ScoringFamily, RoundCallOffOwner | null>>;

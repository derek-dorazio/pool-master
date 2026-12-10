import { MatchStatus, PredictionVoidReason } from './enums';
import type { SportEventRoundMatch } from './sport-catalog-types';
import type { PredictionVoid } from './types';

/**
 * Statuses of a game still to be played (#1791): SCHEDULED, and POSTPONED, which a game takes only
 * before it begins. Both lock its picks at its time, new or old, and neither has a score.
 */
export const UNPLAYED_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.SCHEDULED, MatchStatus.POSTPONED];

/** Whether a game is still to be played: scheduled, or postponed before it began. */
export function isMatchUnplayed(status: MatchStatus): boolean {
  return UNPLAYED_MATCH_STATUSES.includes(status);
}

/**
 * The one rule for whether a game has started (#3058, Derek 12-10, the slot rule `hasSeasonSlotStarted`
 * at game level): picks lock at the posted kickoff. A game has started once, not cancelled, its posted
 * kickoff has passed, however late the feed is; the feed's status and any period score never decide
 * it, so a game the feed calls under way early has not started until its kickoff. A cancelled game
 * never starts, and one with no kickoff yet has not. The caller gives the kickoff it reads (a Game's
 * own, `gameKickoffOf`, else its event's start). The squares auto-draw read restates it in Prisma.
 */
export function hasGameStarted(game: { status: MatchStatus; kickoff: Date | null }, now: Date): boolean {
  if (game.status === MatchStatus.CANCELLED || game.kickoff === null) return false;
  return game.kickoff.getTime() <= now.getTime();
}

/** Statuses of a Match that will not be played further: its result is in, or it was cancelled. */
export const DECIDED_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.COMPLETED, MatchStatus.CANCELLED];

/** Whether a Match will not be played further: its result is in, or it was cancelled. */
export function isMatchDecided(status: MatchStatus): boolean {
  return DECIDED_MATCH_STATUSES.includes(status);
}

/**
 * Why picks on a game of a weekly pool are void (#2016), or null when they stand: the feed
 * postponed it (only on its POSTPONED, never on silence), or moved it to another slot, its every
 * Game played elsewhere now. A bracket's postponed game is still played, so a bracket voids nothing.
 */
export function gamePickVoidReasonOf(match: Pick<SportEventRoundMatch, 'status' | 'games'>): PredictionVoidReason | null {
  if (match.status === MatchStatus.POSTPONED) return PredictionVoidReason.GAME_POSTPONED;
  if (match.games.length > 0 && match.games.every((game) => game.movedToGameId !== null)) return PredictionVoidReason.GAME_MOVED;
  return null;
}

/** The picks that stand (#2016): a voided pick counts for nothing, and only a survivor season reads it. */
export function standingPicks<Pick extends { void: PredictionVoid | null }>(picks: readonly Pick[]): Pick[] {
  return picks.filter((pick) => pick.void === null);
}

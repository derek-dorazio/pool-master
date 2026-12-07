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

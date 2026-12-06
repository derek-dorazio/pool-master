/**
 * BALLDONTLIE's normalized game lifecycle (`CompetitionStatusState`), which every league's
 * document shares, and what PoolMaster reads from it (#1496): the game state the GAME live-score
 * category carries. Whether an event is over is never read from it: our event completes from its
 * slots (#2354).
 */

import { ProviderGameState } from '@poolmaster/shared/domain';
import { z } from 'zod';

/** The vendor's normalized lifecycle state (`CompetitionStatusState`). */
export const CompetitionStatusState = {
  SCHEDULED: 'scheduled',
  IN_PROGRESS: 'in_progress',
  FINAL: 'final',
  POSTPONED: 'postponed',
  CANCELED: 'canceled',
  DELAYED: 'delayed',
  SUSPENDED: 'suspended',
  ABANDONED: 'abandoned',
  UNKNOWN: 'unknown',
} as const;
export type CompetitionStatusState = (typeof CompetitionStatusState)[keyof typeof CompetitionStatusState];

export const competitionStatusStateSchema = z.enum(CompetitionStatusState);

/**
 * A team's score on a game, as every league's feed sends it: null until the game has one. Some
 * documents list a game's score as a plain integer (`NFLGame`, `NBAGame`), yet their own examples
 * and the live feed send null for a game not yet played, so every league reads it as nullable. A
 * null score is no result, never 0.
 */
export const feedGameScoreSchema = z.number().int().nullable().optional();

/** The game state each vendor state reports; `unknown` has none, and its game is left out. */
export const GAME_STATE_BY_STATUS: Readonly<Record<Exclude<CompetitionStatusState, 'unknown'>, ProviderGameState>> = {
  [CompetitionStatusState.SCHEDULED]: ProviderGameState.SCHEDULED,
  [CompetitionStatusState.IN_PROGRESS]: ProviderGameState.IN_PROGRESS,
  [CompetitionStatusState.DELAYED]: ProviderGameState.IN_PROGRESS,
  [CompetitionStatusState.SUSPENDED]: ProviderGameState.IN_PROGRESS,
  [CompetitionStatusState.FINAL]: ProviderGameState.FINAL,
  [CompetitionStatusState.POSTPONED]: ProviderGameState.POSTPONED,
  [CompetitionStatusState.CANCELED]: ProviderGameState.CANCELLED,
  [CompetitionStatusState.ABANDONED]: ProviderGameState.CANCELLED,
};

/** Whether a game in this state has a score worth reading: one before tip-off means nothing. */
export function hasStarted(state: ProviderGameState): boolean {
  return state === ProviderGameState.IN_PROGRESS || state === ProviderGameState.FINAL;
}

/**
 * A game's two teams when the vendor states both, or null for one it lists before both are
 * decided, such as next round's game (#2620). Every score mapper leaves such a row out, as the
 * schedule does: one undecided game never fails the batch of scores beside it.
 */
export function bothTeamsStated<T>(home: T | null | undefined, away: T | null | undefined): { home: T; away: T } | null {
  return home === null || home === undefined || away === null || away === undefined ? null : { home, away };
}

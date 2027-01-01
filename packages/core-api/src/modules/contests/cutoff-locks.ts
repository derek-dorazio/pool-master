/**
 * The Game locks some contests' cutoffs close at, read for the window rules in `entry-window.ts`.
 */

import type { GameLock } from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import { type ContestCutoff } from './entry-window';
import { ContestCutoffKind } from '@poolmaster/shared/domain';

/**
 * The Games these cutoffs close at, each once, in the order given: a squares contest's own Game.
 * A cutoff at a contest's covered slots names none, since the slot's lock is on the contest.
 */
export function cutoffGameIds(cutoffs: readonly ContestCutoff[]): string[] {
  return [...new Set(cutoffs.flatMap((cutoff) => (cutoff.kind === ContestCutoffKind.GAME_START ? [cutoff.sportEventRoundMatchGameId] : [])))];
}

/**
 * The lock of each Game these cutoffs close at (`EventGamesReads.gameLocks`), in one read however
 * many contests; none when no cutoff is at a Game, and then nothing is read. What `cutoffTiming`
 * and `contestPickWindows` are given. Called by every read of when contests close: the contests
 * module's windows, go-live, Create contest's timings and the notices.
 *
 * Don't use for: when a Game kicks off (use `EventGamesReads.gameTimes`); the locks a move is
 * telling of, which its event carries.
 */
export async function readCutoffLocks(eventGames: Pick<EventGamesReads, 'gameLocks'>, cutoffs: readonly ContestCutoff[]): Promise<GameLock[]> {
  const gameIds = cutoffGameIds(cutoffs);
  return gameIds.length === 0 ? [] : eventGames.gameLocks(gameIds);
}

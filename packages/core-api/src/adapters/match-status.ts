/**
 * The one writer of a Match's and a Game's status (#3160): both move only here, by a declared move
 * of `MATCH_STATUS_MOVES`. Every adapter that writes a result, a live status or a sync's scores
 * calls these inside its own transaction. A row already in the move's `to` is written too, so the
 * columns that ride along (a Game's completion time) are written again with a result that does not
 * change its status; a row in any status the move does not start from is left alone. Each answers
 * the ids it wrote.
 */

import type { Prisma } from '@prisma/client';
import type { MatchEnding, MatchStatus, MatchStatusMove } from '@poolmaster/shared/domain';

/** The statuses a move writes over: the ones it starts from, and its own `to`. */
function writtenFrom(move: MatchStatusMove): MatchStatus[] {
  return [...move.from, move.to];
}

/**
 * Moves these Matches, each still in a status the move starts from (or already in its `to`), with
 * how a result ended when one is written in the same statement. Left out, the ending is left as it is.
 */
export async function moveMatchStatus(tx: Prisma.TransactionClient, matchIds: readonly string[], move: MatchStatusMove, ending?: MatchEnding): Promise<string[]> {
  if (matchIds.length === 0) return [];
  const rows = await tx.sportEventRoundMatch.updateManyAndReturn({
    where: { id: { in: [...matchIds] }, status: { in: writtenFrom(move) } },
    data: { status: move.to, ...(ending !== undefined && { ending }) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/**
 * Moves every Match the filter matches (a whole event's field rounds), read in the same statement,
 * each still in a status the move starts from (or already in its `to`).
 */
export async function moveMatchesWhere(tx: Prisma.TransactionClient, where: Prisma.SportEventRoundMatchWhereInput, move: MatchStatusMove): Promise<string[]> {
  const rows = await tx.sportEventRoundMatch.updateManyAndReturn({
    where: { AND: [where, { status: { in: writtenFrom(move) } }] },
    data: { status: move.to },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/**
 * Moves these Games, each still in a status the move starts from (or already in its `to`), with
 * their completion time: when a COMPLETED result was written, null for any other (#1889). Left
 * out, the completion time is left as it is.
 */
export async function moveGameStatus(tx: Prisma.TransactionClient, gameIds: readonly string[], move: MatchStatusMove, completedAt?: Date | null): Promise<string[]> {
  if (gameIds.length === 0) return [];
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { id: { in: [...gameIds] }, status: { in: writtenFrom(move) } },
    data: { status: move.to, ...(completedAt !== undefined && { completedAt }) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** Moves every Game the filter matches, read in the same statement, as `moveMatchesWhere` does Matches; their completion time is left as it is. */
export async function moveGamesWhere(tx: Prisma.TransactionClient, where: Prisma.SportEventRoundMatchGameWhereInput, move: MatchStatusMove): Promise<string[]> {
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { AND: [where, { status: { in: writtenFrom(move) } }] },
    data: { status: move.to },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/**
 * The one writer of a Match's and a Game's status (#3160): both are created only here, each row
 * with the status it starts in, and move only here, by a declared move of `MATCH_STATUS_MOVES`.
 * Every adapter that loads a bracket, adds a sync's Games, writes a result, a live status or a
 * sync's scores calls these inside its own transaction. A row already in the move's `to` is written too, so the
 * columns that ride along (a Game's completion time) are written again with a result that does not
 * change its status; a row in any status the move does not start from is left alone. Each answers
 * the ids it wrote.
 */

import type { Prisma } from '@prisma/client';
import type { MatchEnding, MatchStatus, MatchStatusMove } from '@poolmaster/shared/domain';
import type { WithoutStatus } from './without-status';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/** A Match row to create: its status is always named, never left to the schema default. */
export type MatchCreateRow = Prisma.SportEventRoundMatchCreateManyInput & { status: MatchStatus };

/** A Game row to create, its status named as a Match's is. */
export type GameCreateRow = Prisma.SportEventRoundMatchGameCreateManyInput & { status: MatchStatus };

/**
 * Creates the Matches, each in the status its row names. Answers the unsent statement, so an
 * array-form transaction can hold it beside the bracket's other inserts.
 */
export function createMatches(db: RepositoryClient | RepositoryTransactionClient, rows: readonly MatchCreateRow[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatch.createMany({ data: [...rows] });
}

/** Creates the Games, each in the status its row names, as `createMatches` does Matches. */
export function createGames(db: RepositoryClient | RepositoryTransactionClient, rows: readonly GameCreateRow[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGame.createMany({ data: [...rows] });
}

/** The statuses a move writes over: the ones it starts from, and its own `to`. */
function writtenFrom(move: MatchStatusMove): MatchStatus[] {
  return [...move.from, move.to];
}

/**
 * Moves these Matches, each still in a status the move starts from (or already in its `to`), with
 * how a result ended when one is written in the same statement. Left out, the ending is left as it is.
 */
export async function moveMatchStatus(tx: RepositoryTransactionClient, matchIds: readonly string[], move: MatchStatusMove, ending?: MatchEnding): Promise<string[]> {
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
export async function moveMatchesWhere(tx: RepositoryTransactionClient, where: Prisma.SportEventRoundMatchWhereInput, move: MatchStatusMove): Promise<string[]> {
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
export async function moveGameStatus(tx: RepositoryTransactionClient, gameIds: readonly string[], move: MatchStatusMove, completedAt?: Date | null): Promise<string[]> {
  if (gameIds.length === 0) return [];
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { id: { in: [...gameIds] }, status: { in: writtenFrom(move) } },
    data: { status: move.to, ...(completedAt !== undefined && { completedAt }) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** Moves every Game the filter matches, read in the same statement, as `moveMatchesWhere` does Matches; their completion time is left as it is. */
export async function moveGamesWhere(tx: RepositoryTransactionClient, where: Prisma.SportEventRoundMatchGameWhereInput, move: MatchStatusMove): Promise<string[]> {
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { AND: [where, { status: { in: writtenFrom(move) } }] },
    data: { status: move.to },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** A write of a Match's columns other than its status. */
export type MatchColumns = WithoutStatus<Prisma.SportEventRoundMatchUncheckedUpdateManyInput>;

/** A write of a Game's columns other than its status. */
export type GameColumns = WithoutStatus<Prisma.SportEventRoundMatchGameUncheckedUpdateManyInput>;

/** Writes one Match's other columns; answers the unsent statement, for an array-form transaction. */
export function updateMatch(db: RepositoryClient | RepositoryTransactionClient, id: string, data: MatchColumns): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatch.update({ where: { id }, data, select: { id: true } });
}

/** Writes the other columns of the Matches the caller's filter picks; answers the unsent statement. */
export function updateMatchesWhere(db: RepositoryClient | RepositoryTransactionClient, where: Prisma.SportEventRoundMatchWhereInput, data: MatchColumns): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatch.updateMany({ where, data });
}

/** Writes one Game's other columns; answers the unsent statement. */
export function updateGame(db: RepositoryClient | RepositoryTransactionClient, id: string, data: GameColumns): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatchGame.update({ where: { id }, data, select: { id: true } });
}

/** Writes the other columns of the Games the caller's filter picks; answers the unsent statement. */
export function updateGamesWhere(db: RepositoryClient | RepositoryTransactionClient, where: Prisma.SportEventRoundMatchGameWhereInput, data: GameColumns): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGame.updateMany({ where, data });
}

/*
 * A Game's side results (#3160). Their status is how a side's part in a FIELD Game ended, the
 * feed's word, and `GAME_SIDE_STATUS_MOVES` lets any status follow any, so these writes take it
 * with the other columns. This file is the one writer of side result rows, as it is of their Games.
 */

/** Creates the side results; answers the unsent statement. */
export function createSideResults(
  db: RepositoryClient | RepositoryTransactionClient,
  rows: readonly Prisma.SportEventRoundMatchGameSideResultCreateManyInput[],
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGameSideResult.createMany({ data: [...rows] });
}

/** Creates the side results and answers them as `select` picks them; answers the unsent statement. */
export function createSideResultsAndReturn<S extends Prisma.SportEventRoundMatchGameSideResultSelect>(
  db: RepositoryClient | RepositoryTransactionClient,
  rows: readonly Prisma.SportEventRoundMatchGameSideResultCreateManyInput[],
  select: S,
) {
  return db.sportEventRoundMatchGameSideResult.createManyAndReturn({ data: [...rows], select });
}

/**
 * Creates the side results a row does not already hold for its Game and side (#3500: a held one
 * stays and is written in place), and answers the sides it created; answers the unsent statement.
 */
export function createMissingSideResults(
  db: RepositoryClient | RepositoryTransactionClient,
  rows: readonly Prisma.SportEventRoundMatchGameSideResultCreateManyInput[],
) {
  return db.sportEventRoundMatchGameSideResult.createManyAndReturn({ data: [...rows], skipDuplicates: true, select: { sportEventRoundMatchSideId: true } });
}

/** Writes one side result's columns; answers the unsent statement. */
export function updateSideResult(
  db: RepositoryClient | RepositoryTransactionClient,
  id: string,
  data: Prisma.SportEventRoundMatchGameSideResultUncheckedUpdateManyInput,
): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatchGameSideResult.update({ where: { id }, data, select: { id: true } });
}

/** Writes the columns of the side results the caller's filter picks; answers the unsent statement. */
export function updateSideResultsWhere(
  db: RepositoryClient | RepositoryTransactionClient,
  where: Prisma.SportEventRoundMatchGameSideResultWhereInput,
  data: Prisma.SportEventRoundMatchGameSideResultUncheckedUpdateManyInput,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGameSideResult.updateMany({ where, data });
}

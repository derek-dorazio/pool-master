/**
 * The one writer of a Match's and a Game's status (#3160): both are created only here, each row
 * with the status it starts in, and move only here, by a declared move of `MATCH_STATUS_MOVES`.
 * Every adapter that loads a bracket, adds a sync's Games, writes a result, a live status or a
 * sync's scores calls these inside its own transaction. A row already in the move's `to` is written too, so the
 * columns that ride along (a Game's completion time) are written again with a result that does not
 * change its status; a row in any status the move does not start from is left alone. Each answers
 * the ids it wrote. A Game's play start (`playStartedAt`, #3558) rides with its status here and is
 * written nowhere else: set from the write's moment on entering IN_PROGRESS when it has none,
 * cleared on a move back to a status in which play has not begun, kept by every other move.
 */

import type { Prisma } from '@prisma/client';
import { isMatchUnplayed, MatchStatus, type MatchEnding, type MatchStatusMove } from '@poolmaster/shared/domain';
import type { WithoutStatus } from './without-status';
import type { TransactionClientFor } from '../composition/model-owners';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { CoveredGames } from '@poolmaster/shared/db';

/** The Match and Game tables as a writer holds them: on the events owner's client, or the whole one until every match adapter is the owner's. */
type MatchTables = RepositoryClient | RepositoryTransactionClient | TransactionClientFor<'events'>;

/** A Match row to create: its status is always named, never left to the schema default. */
export type MatchCreateRow = Prisma.SportEventRoundMatchCreateManyInput & { status: MatchStatus };

/** A Game row to create, its status named as a Match's is; its play start is the owner's to write. */
export type GameCreateRow = Omit<Prisma.SportEventRoundMatchGameCreateManyInput, 'playStartedAt'> & { status: MatchStatus; readonly playStartedAt?: never };

/**
 * Creates the Matches, each in the status its row names. Answers the unsent statement, so an
 * array-form transaction can hold it beside the bracket's other inserts.
 */
export function createMatches(db: MatchTables, rows: readonly MatchCreateRow[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatch.createMany({ data: [...rows] });
}

/**
 * Creates the Games, each in the status its row names, as `createMatches` does Matches. A Game
 * created IN_PROGRESS (a feed's round already under way) has its play start at `at`, the write's
 * moment, which such a write must name.
 */
export function createGames(db: MatchTables, rows: readonly GameCreateRow[], at: Date | null = null): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGame.createMany({ data: rows.map((row) => ({ ...row, ...(row.status === MatchStatus.IN_PROGRESS && { playStartedAt: playStartOf(at) }) })) });
}

/** The moment a write that starts a Game's play names: one that names none is a defect of its caller. */
function playStartOf(at: Date | null): Date {
  if (at === null) throw new Error('A write that moves a Game to IN_PROGRESS names its moment, for the Game\'s play start.');
  return at;
}

/** A Game's play start as a move to `to` writes it in its status statement: cleared when play has not begun, otherwise left. */
function playStartClearedBy(to: MatchStatus): { playStartedAt?: null } {
  return isMatchUnplayed(to) ? { playStartedAt: null } : {};
}

/**
 * Sets the play start of the Games just moved IN_PROGRESS that have none (#3558): a second
 * statement only when one of them is entering play, so a sync that repeats a live status writes one.
 */
async function startPlayOf(tx: MatchTables, rows: readonly { id: string; playStartedAt: Date | null }[], to: MatchStatus, at: Date | null): Promise<void> {
  if (to !== MatchStatus.IN_PROGRESS) return;
  const entering = rows.filter((row) => row.playStartedAt === null).map((row) => row.id);
  if (entering.length === 0) return;
  await tx.sportEventRoundMatchGame.updateMany({ where: { id: { in: entering }, playStartedAt: null }, data: { playStartedAt: playStartOf(at) } });
}

/** The statuses a move writes over: the ones it starts from, and its own `to`. */
function writtenFrom(move: MatchStatusMove): MatchStatus[] {
  return [...move.from, move.to];
}

/**
 * Moves these Matches, each still in a status the move starts from (or already in its `to`), with
 * how a result ended when one is written in the same statement. Left out, the ending is left as it is.
 */
export async function moveMatchStatus(tx: MatchTables, matchIds: readonly string[], move: MatchStatusMove, ending?: MatchEnding): Promise<string[]> {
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
export async function moveMatchesWhere(tx: MatchTables, where: Prisma.SportEventRoundMatchWhereInput, move: MatchStatusMove): Promise<string[]> {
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
 * out, the completion time is left as it is. `at` is the write's moment, the play start of a Game
 * it moves into IN_PROGRESS (#3558); a write that can move none there may name none.
 */
export async function moveGameStatus(tx: MatchTables, gameIds: readonly string[], move: MatchStatusMove, at: Date | null, completedAt?: Date | null): Promise<string[]> {
  if (gameIds.length === 0) return [];
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { id: { in: [...gameIds] }, status: { in: writtenFrom(move) } },
    data: { status: move.to, ...(completedAt !== undefined && { completedAt }), ...playStartClearedBy(move.to) },
    select: { id: true, playStartedAt: true },
  });
  await startPlayOf(tx, rows, move.to, at);
  return rows.map((row) => row.id);
}

/** Moves every Game the filter matches, read in the same statement, as `moveMatchesWhere` does Matches; their completion time is left as it is, their play start moved as `moveGameStatus` moves it. */
export async function moveGamesWhere(tx: MatchTables, where: Prisma.SportEventRoundMatchGameWhereInput, move: MatchStatusMove, at: Date | null): Promise<string[]> {
  const rows = await tx.sportEventRoundMatchGame.updateManyAndReturn({
    where: { AND: [where, { status: { in: writtenFrom(move) } }] },
    data: { status: move.to, ...playStartClearedBy(move.to) },
    select: { id: true, playStartedAt: true },
  });
  await startPlayOf(tx, rows, move.to, at);
  return rows.map((row) => row.id);
}

/** A write of a Match's columns other than its status. */
export type MatchColumns = WithoutStatus<Prisma.SportEventRoundMatchUncheckedUpdateManyInput>;

/** A write of a Game's columns other than its status and the play start that rides with it. */
export type GameColumns = Omit<WithoutStatus<Prisma.SportEventRoundMatchGameUncheckedUpdateManyInput>, 'playStartedAt'> & { readonly playStartedAt?: never };

/** Writes one Match's other columns; answers the unsent statement, for an array-form transaction. */
export function updateMatch(db: MatchTables, id: string, data: MatchColumns): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatch.update({ where: { id }, data, select: { id: true } });
}

/** The client a write of Matches by filter is sent on: the whole one, or the events owner's. */
interface MatchWriteClient {
  readonly sportEventRoundMatch: MatchUpdateManyDelegate;
}

interface MatchUpdateManyDelegate {
  updateMany(args: { where: Prisma.SportEventRoundMatchWhereInput; data: MatchColumns }): Prisma.PrismaPromise<Prisma.BatchPayload>;
}

/** The client a write of Games by filter is sent on, as `MatchWriteClient`. */
interface GameWriteClient {
  readonly sportEventRoundMatchGame: GameUpdateManyDelegate;
}

interface GameUpdateManyDelegate {
  updateMany(args: { where: Prisma.SportEventRoundMatchGameWhereInput; data: GameColumns }): Prisma.PrismaPromise<Prisma.BatchPayload>;
}

/** Writes the other columns of the Matches the caller's filter picks; answers the unsent statement. */
export function updateMatchesWhere(db: MatchWriteClient, where: Prisma.SportEventRoundMatchWhereInput, data: MatchColumns): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatch.updateMany({ where, data });
}

/** Writes one Game's other columns; answers the unsent statement. */
export function updateGame(db: MatchTables, id: string, data: GameColumns): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatchGame.update({ where: { id }, data, select: { id: true } });
}

/** Writes the other columns of the Games the caller's filter picks; answers the unsent statement. */
export function updateGamesWhere(db: GameWriteClient, where: Prisma.SportEventRoundMatchGameWhereInput, data: GameColumns): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGame.updateMany({ where, data });
}

/*
 * A Game's side results (#3160). Their status is how a side's part in a FIELD Game ended, the
 * feed's word, and `GAME_SIDE_STATUS_MOVES` lets any status follow any, so these writes take it
 * with the other columns. This file is the one writer of side result rows, as it is of their Games.
 */

/** Creates the side results; answers the unsent statement. */
export function createSideResults(
  db: MatchTables,
  rows: readonly Prisma.SportEventRoundMatchGameSideResultCreateManyInput[],
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGameSideResult.createMany({ data: [...rows] });
}

/** Creates the side results and answers them as `select` picks them; answers the unsent statement. */
export function createSideResultsAndReturn<S extends Prisma.SportEventRoundMatchGameSideResultSelect>(
  db: MatchTables,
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
  db: MatchTables,
  rows: readonly Prisma.SportEventRoundMatchGameSideResultCreateManyInput[],
) {
  return db.sportEventRoundMatchGameSideResult.createManyAndReturn({ data: [...rows], skipDuplicates: true, select: { id: true, sportEventRoundMatchSideId: true } });
}

/** Writes one side result's columns; answers the unsent statement. */
export function updateSideResult(
  db: MatchTables,
  id: string,
  data: Prisma.SportEventRoundMatchGameSideResultUncheckedUpdateManyInput,
): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventRoundMatchGameSideResult.update({ where: { id }, data, select: { id: true } });
}

/** Writes the columns of the side results the caller's filter picks; answers the unsent statement. */
export function updateSideResultsWhere(
  db: MatchTables,
  where: Prisma.SportEventRoundMatchGameSideResultWhereInput,
  data: Prisma.SportEventRoundMatchGameSideResultUncheckedUpdateManyInput,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventRoundMatchGameSideResult.updateMany({ where, data });
}

/** The Games of an event placed in these Season slots: what a player's stats and scores of a contest are read from. */
export function coveredGamesWhere({ sportEventId, seasonSlotIds }: CoveredGames) {
  return { sportEventId, eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } } } satisfies Prisma.SportEventRoundMatchGameWhereInput;
}

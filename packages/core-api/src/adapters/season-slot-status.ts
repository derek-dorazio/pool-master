/**
 * The one writer of a Season slot's status and its window status (#3160): it moves only here, by a declared move of
 * `SEASON_SLOT_STATUS_MOVES`, guarded by the statuses it moves from. The slot status repository
 * calls it, and a result writer that works a slot's status out in its own transaction (#3116)
 * calls it there. A slot is created by leaving the column out: the schema default,
 * SCHEDULED, is the first row of the table.
 *
 * Every write here forgets the request's remembered contest reads (#3834): a contest read joins its
 * covered slots' status, lock, start, end and label, so a slot write makes it stale. A helper that
 * answers an unsent statement forgets when it builds the statement, which its caller sends next:
 * read no contest between building a slot write and sending it, or the read remembers the old
 * slot again. A created slot is covered by no contest yet, so a create forgets nothing.
 */

import { type Prisma, PrismaStartPrecision } from '@prisma/client';
import type { WithoutStatus } from './without-status';
import type { SlotStatusSetBy } from '@poolmaster/shared/db';
import type { SeasonSlotStatusMove, SlotWindow, SlotWindowStatusMove, StartPrecision } from '@poolmaster/shared/domain';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';
import { forgetReads, ReadMemoKey } from '../core/request-read-memo';

/** Forgets the request's remembered contest reads, which join their covered slots, and answers `write`. */
function forgettingContests<T>(write: T): T {
  forgetReads(ReadMemoKey.contest);
  return write;
}

/** A slot a status move moved. */
export interface MovedSeasonSlot {
  readonly id: string;
  /** A test slot (#2096), which holds no finding for the move to resolve. */
  readonly isTestData: boolean;
}

/**
 * Moves every one of the slots still in one of the move's `from` statuses, in one guarded write,
 * and answers those this call moved: a slot another caller already moved is neither moved nor
 * answered. A root admin's move records `setBy`; any other clears whoever set it last. The one
 * caller, `PrismaSlotStatusRepository`, resolves the findings a settle answers.
 */
export async function moveSeasonSlotStatus(
  db: ClientFor<'sportCatalog'>,
  seasonSlotIds: readonly string[],
  move: SeasonSlotStatusMove,
  setBy?: SlotStatusSetBy,
): Promise<MovedSeasonSlot[]> {
  if (seasonSlotIds.length === 0) return [];
  const rows = await db.sportLeagueSeasonCompetitionSlot.updateManyAndReturn({
    where: { id: { in: [...seasonSlotIds] }, status: { in: [...move.from] } },
    data: { status: move.to, statusSetAt: setBy?.at ?? null, statusSetByUserId: setBy?.userId ?? null },
    select: { id: true, isTestData: true },
  });
  forgetReads(ReadMemoKey.contest);
  return rows;
}

/**
 * A test slot a root admin started begins at `startsNow` (#3078): its posted start still ahead of it
 * moves to it. A slot no event plays, and a real one, whose starts are the feed's, are left alone.
 * Due: a test slot's posted start still ahead of the moment a root admin starts it, which moves to it.
 */
export async function moveTestSlotStart(db: ClientFor<'sportCatalog'>, seasonSlotId: string, startsNow: Date): Promise<void> {
  await forgettingContests(db.sportLeagueSeasonCompetitionSlot.updateMany({
    where: { id: seasonSlotId, isTestData: true, eventSlot: { isNot: null }, startsAt: { gt: startsNow } },
    data: { startsAt: startsNow, startsAtPrecision: PrismaStartPrecision.DATE_TIME },
  }));
}

/**
 * Sets a Season slot's date window, its dates and its status together (#3160): the feed's or a
 * root admin's window replaces the last one, in either status, as `SLOT_WINDOW_STATUS_MOVES` lets
 * any status follow any. Answers the unsent statement.
 */
export function writeSlotWindow(db: TransactionClientFor<'sportCatalog'>, seasonSlotId: string, window: SlotWindow): Prisma.PrismaPromise<{ id: string }> {
  return forgettingContests(db.sportLeagueSeasonCompetitionSlot.update({
    where: { id: seasonSlotId },
    data: { windowStartsAt: window.startsAt, windowEndsAt: window.endsAt, windowStatus: window.status },
    select: { id: true },
  }));
}

/**
 * Confirms the guessed windows of the slots, a declared move of `SLOT_WINDOW_STATUS_MOVES`, guarded
 * by the status it moves from: a window a root admin set again meanwhile is left alone. Answers the
 * unsent statement.
 */
export function moveSlotWindowStatus(
  db: TransactionClientFor<'sportCatalog'>,
  seasonSlotIds: readonly string[],
  move: SlotWindowStatusMove,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return forgettingContests(db.sportLeagueSeasonCompetitionSlot.updateMany({
    where: { id: { in: [...seasonSlotIds] }, windowStatus: { in: [...move.from] } },
    data: { windowStatus: move.to },
  }));
}

/**
 * Data for a Season slot's columns other than its status, its window status and its results
 * revision, which has one writer (`raiseSeasonSlotResultsRevision`, #4553).
 */
type WithoutSlotStatuses<T> = Omit<WithoutStatus<T>, 'windowStatus' | 'resultsRevision' | 'resultsRevisedAt'> & { readonly windowStatus?: never; readonly resultsRevision?: never; readonly resultsRevisedAt?: never };

/**
 * A start and its precision written together or not at all (#3097): the database check holds them
 * set together, and this makes a write of one without the other not compile.
 */
type WithStartPrecision<T> = Omit<T, 'startsAt' | 'startsAtPrecision'> & (
  | { readonly startsAt?: never; readonly startsAtPrecision?: never }
  | { readonly startsAt: Date; readonly startsAtPrecision: StartPrecision }
  | { readonly startsAt: null; readonly startsAtPrecision: null }
);

/** An end and its precision written together or not at all (#3570), as `WithStartPrecision` does for the start. */
type WithEndPrecision<T> = Omit<T, 'endsAt' | 'endsAtPrecision'> & (
  | { readonly endsAt?: never; readonly endsAtPrecision?: never }
  | { readonly endsAt: Date; readonly endsAtPrecision: StartPrecision }
  | { readonly endsAt: null; readonly endsAtPrecision: null }
);

/** A write of a Season slot's columns other than its status and its window status. */
export type SeasonSlotColumns = WithEndPrecision<WithStartPrecision<WithoutSlotStatuses<Prisma.SportLeagueSeasonCompetitionSlotUncheckedUpdateManyInput>>>;

/** Creates one Season slot in its first status (the column's default), and its window in any status. Answers it as `select` picks it. */
export function createSeasonSlot<S extends Prisma.SportLeagueSeasonCompetitionSlotSelect>(
  db: TransactionClientFor<'sportCatalog'>,
  data: WithEndPrecision<WithStartPrecision<WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotCreateManyInput>>>,
  select: S,
) {
  return db.sportLeagueSeasonCompetitionSlot.create({ data, select });
}

/** Creates the Season slots, each in its first status. Answers them as `select` picks them. */
export function createSeasonSlots<S extends Prisma.SportLeagueSeasonCompetitionSlotSelect>(
  db: TransactionClientFor<'sportCatalog'>,
  rows: readonly WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotCreateManyInput>[],
  select: S,
) {
  return db.sportLeagueSeasonCompetitionSlot.createManyAndReturn({ data: [...rows], select });
}

/**
 * Raises each of these Season slots' results revision by one, stamped `at` (#4553): the one write
 * of `resultsRevision`, one statement however many slots. Answers the unsent statement.
 */
export function raiseSeasonSlotResultsRevision(db: TransactionClientFor<'sportCatalog'>, seasonSlotIds: readonly string[], at: Date): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return forgettingContests(db.sportLeagueSeasonCompetitionSlot.updateMany({
    where: { id: { in: [...new Set(seasonSlotIds)] } },
    data: { resultsRevision: { increment: 1 }, resultsRevisedAt: at },
  }));
}

/** Writes one Season slot's other columns; answers the unsent statement. */
export function updateSeasonSlot(db: TransactionClientFor<'sportCatalog'>, id: string, data: SeasonSlotColumns): Prisma.PrismaPromise<{ id: string }> {
  return forgettingContests(db.sportLeagueSeasonCompetitionSlot.update({ where: { id }, data, select: { id: true } }));
}

/** Writes the other columns of the Season slots the caller's filter picks; answers the unsent statement. */
export function updateSeasonSlotsWhere(
  db: TransactionClientFor<'sportCatalog'>,
  where: Prisma.SportLeagueSeasonCompetitionSlotWhereInput,
  data: SeasonSlotColumns,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return forgettingContests(db.sportLeagueSeasonCompetitionSlot.updateMany({ where, data }));
}

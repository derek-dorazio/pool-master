/**
 * The one writer of an event's field rows (`SportEventParticipant`, #3160). A row's status is its
 * place in the event, the feed's or the root admin's word, and `SPORT_EVENT_PARTICIPANT_STATUS_MOVES`
 * lets any status follow any, so these writes take it with the other columns. Every other file
 * creates or changes a field row through them.
 */

import type { Prisma } from '@prisma/client';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

type Db = RepositoryClient | RepositoryTransactionClient;

/** Creates the field rows; answers the unsent statement. */
export function createFieldRows(db: Db, rows: readonly Prisma.SportEventParticipantCreateManyInput[]): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventParticipant.createMany({ data: [...rows] });
}

/** Creates the field rows and answers them as `select` picks them; answers the unsent statement. */
export function createFieldRowsAndReturn<S extends Prisma.SportEventParticipantSelect>(db: Db, rows: readonly Prisma.SportEventParticipantCreateManyInput[], select: S) {
  return db.sportEventParticipant.createManyAndReturn({ data: [...rows], select });
}

/** Writes one field row's columns; answers the unsent statement. */
export function updateFieldRow(db: Db, id: string, data: Prisma.SportEventParticipantUncheckedUpdateManyInput): Prisma.PrismaPromise<{ id: string }> {
  return db.sportEventParticipant.update({ where: { id }, data, select: { id: true } });
}

/** Writes the columns of the field rows the caller's filter picks; answers the unsent statement. */
export function updateFieldRowsWhere(db: Db, where: Prisma.SportEventParticipantWhereInput, data: Prisma.SportEventParticipantUncheckedUpdateManyInput): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportEventParticipant.updateMany({ where, data });
}

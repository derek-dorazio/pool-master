/**
 * The one writer of a Season slot's status (#3160): it moves only here, by a declared move of
 * `SEASON_SLOT_STATUS_MOVES`, guarded by the statuses it moves from. The slot status repository
 * calls it, and a result writer that works a slot's status out in its own transaction (#3116)
 * calls it there. A slot is created by leaving the column out: the schema default,
 * SCHEDULED, is the first row of the table.
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import type { WithoutStatus } from './without-status';
import type { SlotStatusSetBy } from '@poolmaster/shared/db';
import type { SeasonSlotStatusMove } from '@poolmaster/shared/domain';

/**
 * Moves every one of the slots still in one of the move's `from` statuses, in one guarded write,
 * and answers the ids this call moved: a slot another caller already moved is neither moved nor
 * answered. A root admin's move records `setBy`; any other clears whoever set it last.
 */
export async function moveSeasonSlotStatus(
  tx: Prisma.TransactionClient,
  seasonSlotIds: readonly string[],
  move: SeasonSlotStatusMove,
  setBy?: SlotStatusSetBy,
): Promise<string[]> {
  if (seasonSlotIds.length === 0) return [];
  const rows = await tx.sportLeagueSeasonCompetitionSlot.updateManyAndReturn({
    where: { id: { in: [...seasonSlotIds] }, status: { in: [...move.from] } },
    data: { status: move.to, statusSetAt: setBy?.at ?? null, statusSetByUserId: setBy?.userId ?? null },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** A write of a Season slot's columns other than its status. */
export type SeasonSlotColumns = WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotUncheckedUpdateManyInput>;

/** Creates one Season slot in its first status (the column's default). Answers it as `select` picks it. */
export function createSeasonSlot<S extends Prisma.SportLeagueSeasonCompetitionSlotSelect>(
  db: PrismaClient | Prisma.TransactionClient,
  data: WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotUncheckedCreateInput>,
  select: S,
) {
  return db.sportLeagueSeasonCompetitionSlot.create({ data, select });
}

/** Creates the Season slots, each in its first status. Answers them as `select` picks them. */
export function createSeasonSlots<S extends Prisma.SportLeagueSeasonCompetitionSlotSelect>(
  db: PrismaClient | Prisma.TransactionClient,
  rows: readonly WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotCreateManyInput>[],
  select: S,
) {
  return db.sportLeagueSeasonCompetitionSlot.createManyAndReturn({ data: [...rows], select });
}

/** Writes one Season slot's other columns; answers the unsent statement. */
export function updateSeasonSlot(db: PrismaClient | Prisma.TransactionClient, id: string, data: SeasonSlotColumns): Prisma.PrismaPromise<{ id: string }> {
  return db.sportLeagueSeasonCompetitionSlot.update({ where: { id }, data, select: { id: true } });
}

/** Writes the other columns of the Season slots the caller's filter picks; answers the unsent statement. */
export function updateSeasonSlotsWhere(
  db: PrismaClient | Prisma.TransactionClient,
  where: Prisma.SportLeagueSeasonCompetitionSlotWhereInput,
  data: SeasonSlotColumns,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.sportLeagueSeasonCompetitionSlot.updateMany({ where, data });
}

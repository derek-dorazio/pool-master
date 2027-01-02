/**
 * A Season slot's status is its Matches' (`SlotStatusService.refreshSlots`) or a root admin's, set
 * by hand (#2013). A test whose slot has no Matches to roll up, or whose subject is not the
 * roll-up, sets it as the root admin does: one of the moves the admin may make
 * (`adminSlotStatusMoves`), recorded with who made it and when, through the production repository.
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { adminSlotStatusMoves, declaredStatusMove, SEASON_SLOT_STATUS_MOVES, type SeasonSlotStatus } from '@poolmaster/shared/domain';
import { adaptersOver, seedUnit } from './adapters-over';

/**
 * Sets each slot's status by hand, as `actorUserId` (a root admin), at `at`. Throws for a move a
 * root admin cannot make (a COMPLETED or CANCELLED slot is final). A slot already at the status is left alone.
 */
export async function setSlotStatusByHand(
  prisma: PrismaClient,
  seasonSlotIds: readonly string[],
  toStatus: SeasonSlotStatus,
  actorUserId: string,
  at: Date = new Date(),
): Promise<void> {
  const repository = adaptersOver(prisma).slotStatuses;
  const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] } }, select: { id: true, status: true } });
  for (const slot of slots) {
    if (slot.status === toStatus) continue;
    const move = adminSlotStatusMoves(slot.status, { playedByEvent: true }).some((each) => each === toStatus) ? declaredStatusMove(SEASON_SLOT_STATUS_MOVES, slot.status, toStatus) : null;
    if (move === null) throw new Error(`A root admin cannot move Season slot ${slot.id} from ${slot.status} to ${toStatus}.`);
    const moved = await seedUnit(prisma, async () => repository.moveStatus(slot.id, { ...move, movedAt: at, setBy: { userId: actorUserId, at } }, []));
    if (!moved) throw new Error(`Season slot ${slot.id} moved while it was set to ${toStatus}.`);
  }
}

/** Sets every Season slot of the event's to `toStatus` by hand (`setSlotStatusByHand`). */
export async function setEventSlotsStatusByHand(prisma: PrismaClient, sportEventId: string, toStatus: SeasonSlotStatus, actorUserId: string, at?: Date): Promise<void> {
  const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  await setSlotStatusByHand(prisma, slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId), toStatus, actorUserId, at);
}

/**
 * Raises each slot's results revision by one, as the write of a corrected result to a settled
 * slot and a root admin's Re-settle do (#4553), through the production repository: the slot's
 * contests are due on it again at their next settle.
 */
export async function raiseSlotResultsRevision(prisma: PrismaClient, seasonSlotIds: readonly string[], at: Date = new Date()): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).slotStatuses.raiseResultsRevision(seasonSlotIds, at));
}

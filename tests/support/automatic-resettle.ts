/**
 * A correction's automatic Re-settle (#3060, #4553) half an hour on, as the clock would have it:
 * each slot's settle job that waits out the quiet window is made due now. For a test on real time
 * that cannot wait the half hour. The one copy: integration, functional and season tests each
 * pass their own client.
 */
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus, BackgroundJobType } from '@poolmaster/shared/domain';
import { SettleSlotContestsJobPayloadSchema } from '../../packages/core-api/src/modules/contests/settle-slot-job-requests';

/** The waiting settles to make due: every one of an event's slots, or one slot's. */
export type WaitingResettles = { sportEventId: string } | { seasonSlotId: string };

export async function automaticResettlesDueNow(prisma: PrismaClient, of: WaitingResettles): Promise<number> {
  const dueNow = new Date();
  const queued = await prisma.backgroundJob.findMany({
    where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED, runAt: { gt: dueNow }, ...('sportEventId' in of ? { sportEventId: of.sportEventId } : {}) },
    select: { id: true, payload: true },
  });
  const waiting = queued
    .map((job) => ({ id: job.id, payload: SettleSlotContestsJobPayloadSchema.parse(job.payload) }))
    .filter((job) => !('seasonSlotId' in of) || job.payload.seasonSlotId === of.seasonSlotId);
  await prisma.backgroundJob.updateMany({ where: { id: { in: waiting.map((job) => job.id) } }, data: { runAt: dueNow } });
  return waiting.length;
}

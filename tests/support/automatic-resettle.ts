/**
 * A correction's automatic Re-settle (#3060) half an hour on, as the clock would have it: each
 * Re-settle of a slot that waits (queued, as first asked for or as its next look while the slot
 * is played again) is made due now, and asked for and first due as of now, so the contests it
 * settles count as since. For a test on real time that cannot wait the half hour. The one copy:
 * integration, functional and season tests each pass their own client.
 */
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus, BackgroundJobType } from '@poolmaster/shared/domain';
import { ResettleSlotContestsJobPayloadSchema } from '../../packages/core-api/src/modules/events/slot-resettle-job-requests';

/** The waiting Re-settles to make due: every one of an event's slots, or one slot's. */
export type WaitingResettles = { sportEventId: string } | { seasonSlotId: string };

export async function automaticResettlesDueNow(prisma: PrismaClient, of: WaitingResettles): Promise<number> {
  const dueNow = new Date();
  const queued = await prisma.backgroundJob.findMany({
    where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED, ...('sportEventId' in of ? { sportEventId: of.sportEventId } : {}) },
    select: { id: true, payload: true },
  });
  const waiting = queued
    .map((job) => ({ id: job.id, payload: ResettleSlotContestsJobPayloadSchema.parse(job.payload) }))
    .filter((job) => !('seasonSlotId' in of) || job.payload.seasonSlotId === of.seasonSlotId);
  await prisma.$transaction(waiting.map((job) => prisma.backgroundJob.update({
    where: { id: job.id },
    data: { runAt: dueNow, payload: { ...job.payload, requestedAt: dueNow.toISOString(), askedAt: dueNow.toISOString() } },
  })));
  return waiting.length;
}

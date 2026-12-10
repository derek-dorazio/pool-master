/**
 * A correction's automatic Re-settle (#3060) half an hour on, as the clock would have it: each
 * Re-settle of the event's slots that waits is made due now and asked for as of now, so the
 * contests it settles count as since. For a test on real time that cannot wait the half hour.
 */
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus, BackgroundJobType } from '@poolmaster/shared/domain';
import { ResettleSlotContestsJobPayloadSchema } from '../../packages/core-api/src/modules/events/slot-resettle-job-requests';

export async function automaticResettlesDueNow(prisma: PrismaClient, sportEventId: string): Promise<number> {
  const dueNow = new Date();
  const waiting = await prisma.backgroundJob.findMany({
    where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED, sportEventId },
    select: { id: true, payload: true },
  });
  await prisma.$transaction(waiting.map((job) => prisma.backgroundJob.update({
    where: { id: job.id },
    data: { runAt: dueNow, payload: { ...ResettleSlotContestsJobPayloadSchema.parse(job.payload), requestedAt: dueNow.toISOString() } },
  })));
  return waiting.length;
}

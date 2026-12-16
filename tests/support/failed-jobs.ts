import type { PrismaClient } from '@prisma/client';
import type { BackgroundJobRequest, JobErrorType } from '@poolmaster/shared/domain';
import { adaptersOver } from './adapters-over';

/** A time before any job a test queues falls due, so the claim below takes only the job it queued. */
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');

/**
 * A job that ran and failed for good, as the job runner leaves one: queued, claimed, then marked
 * failed (`BackgroundJobRepository.markFailed`) with the error type its run met. Answers its id.
 * `prisma` is the app's client (the integration app client), whose claim runs in a unit of work.
 */
export async function failedJob(prisma: PrismaClient, request: Omit<BackgroundJobRequest, 'runAt'>, errorType: JobErrorType, completedAt: Date = new Date()): Promise<string> {
  const jobs = adaptersOver(prisma).backgroundJobs;
  const job = await jobs.enqueueReturning({ ...request, runAt: LONG_AGO });
  const claims = await jobs.claimDue({ now: LONG_AGO, limit: 1, leaseUntil: new Date(LONG_AGO.getTime() + 60_000) });
  const claim = claims.find((each) => each.id === job.id);
  if (claim === undefined) throw new Error(`Job ${job.id} was not the one claimed; another job was due before it.`);
  if (!(await jobs.markFailed(claim, { error: 'failed in a test', errorType, completedAt }))) throw new Error(`Job ${job.id} was not marked failed.`);
  return job.id;
}

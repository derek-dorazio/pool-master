import type { PrismaClient } from '@prisma/client';
import { JobErrorType, JobStartedAs, JobTrigger, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { BackgroundJobQueue, type JobRequests } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { adaptersOver, ownersOver, seedUnit } from './adapters-over';

/** A time before any job a test queues falls due, so the claim below takes only the job it queued. */
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');

/**
 * A job that ran and failed for good, as the job runner leaves one: queued, claimed, then marked
 * failed (`BackgroundJobDelivery.markFailed`) with the error type its run met. Answers its id.
 * `prisma` is the app's client (the integration app client), whose claim runs in a unit of work.
 */
export async function failedJob(prisma: PrismaClient, request: Omit<BackgroundJobRequest, 'runAt'>, errorType: JobErrorType, completedAt: Date = new Date()): Promise<string> {
  const { backgroundJobs: jobs, jobDelivery: delivery } = ownersOver(prisma).jobQueue;
  const job = await seedUnit(prisma, async () => jobs.enqueueReturning({ ...request, runAt: LONG_AGO }));
  const claims = await seedUnit(prisma, async () => delivery.claimDue({ now: LONG_AGO, limit: 1, leaseUntil: new Date(LONG_AGO.getTime() + 60_000) }));
  const claim = claims.find((each) => each.id === job.id);
  if (claim === undefined) throw new Error(`Job ${job.id} was not the one claimed; another job was due before it.`);
  if (!(await seedUnit(prisma, async () => delivery.markFailed(claim, { error: 'failed in a test', errorType, completedAt })))) throw new Error(`Job ${job.id} was not marked failed.`);
  return job.id;
}

/**
 * A job that ran and succeeded, as the job runner leaves one: queued, claimed, then marked
 * SUCCEEDED (`BackgroundJobDelivery.markSucceeded`) at `completedAt`. Answers its id.
 */
export async function succeededJob(prisma: PrismaClient, request: Omit<BackgroundJobRequest, 'runAt'>, completedAt: Date = new Date()): Promise<string> {
  const { backgroundJobs: jobs, jobDelivery: delivery } = ownersOver(prisma).jobQueue;
  const job = await seedUnit(prisma, async () => jobs.enqueueReturning({ ...request, runAt: LONG_AGO }));
  const claims = await seedUnit(prisma, async () => delivery.claimDue({ now: LONG_AGO, limit: 1, leaseUntil: new Date(LONG_AGO.getTime() + 60_000) }));
  const claim = claims.find((each) => each.id === job.id);
  if (claim === undefined) throw new Error(`Job ${job.id} was not the one claimed; another job was due before it.`);
  if (!(await seedUnit(prisma, async () => delivery.markSucceeded(claim, completedAt, { changedCount: 1 })))) throw new Error(`Job ${job.id} was not marked succeeded.`);
  return job.id;
}

/**
 * A job that ran and finished with one of its items done and one failed (#4495), as the job runner
 * leaves one: its items listed, claimed and ended, then the job closed by that. For a type whose
 * items are claimed. Answers its id.
 */
export async function partlyFailedJob(prisma: PrismaClient, request: Omit<BackgroundJobRequest, 'runAt'>, completedAt: Date = new Date()): Promise<string> {
  const { backgroundJobs: jobs, jobDelivery: delivery } = ownersOver(prisma).jobQueue;
  const unit = <T>(call: () => Promise<T>) => seedUnit(prisma, call);
  const leaseUntil = new Date(LONG_AGO.getTime() + 60_000);
  const job = await unit(async () => jobs.enqueueReturning({ ...request, runAt: LONG_AGO }));
  const claimOf = async () => {
    const claim = (await unit(async () => delivery.claimDue({ now: LONG_AGO, limit: 1, leaseUntil }))).find((each) => each.id === job.id);
    if (claim === undefined) throw new Error(`Job ${job.id} was not the one claimed; another job was due before it.`);
    return claim;
  };
  const list = await claimOf();
  await unit(async () => delivery.markListed(list, [{ subject: { code: 'DONE' }, name: 'A done item' }, { subject: { code: 'FAILED' }, name: 'A failed item' }], LONG_AGO));
  const items = await unit(async () => delivery.items.claimDue({ now: LONG_AGO, limit: 2, leaseUntil }));
  for (const { item } of items) {
    await unit(async () => (item.subject.code === 'DONE'
      ? delivery.items.markSucceeded(item, completedAt, { changedCount: 1 })
      : delivery.items.markFailed(item, { error: 'failed in a test', errorType: JobErrorType.BAD_DATA, completedAt })));
  }
  const close = await claimOf();
  if (!(await unit(async () => delivery.markCompletedWithItemErrors(close, completedAt, { changedCount: 1, itemErrorCount: 1 })))) throw new Error(`Job ${job.id} was not marked completed with item errors.`);
  return job.id;
}

/**
 * Builds job requests as the app's own builders do (`rateLeaguePlayersRequest` and the like), with
 * its payload checked, its scope and its dedupe key, started by the system. It queues nothing.
 */
export function systemJobRequests(prisma: PrismaClient): JobRequests {
  return new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, jobs: adaptersOver(prisma).backgroundJobs, currentStart: () => ({ trigger: JobTrigger.SYSTEM }), now: () => new Date() });
}

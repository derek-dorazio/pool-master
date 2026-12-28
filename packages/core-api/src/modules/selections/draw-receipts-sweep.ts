/**
 * The Sweepstakes receipts sweep (#1171, #2853, #3415): every five minutes it queues one
 * SWEEPSTAKES_DRAW_RECEIPTS job per draw still owing its receipts, in one insert, and sends none
 * itself; each job (`DrawReceipts.sendForContest`) sends one draw's. A draw whose job is still
 * waiting queues nothing more. Its root hands it its due read and the job starter only
 * (architecture-rules §4).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { DueNotifications } from '../notifications/due-notifications-scheduler';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { sweepstakesDrawReceiptsJob } from './draw-receipts-job';

export interface DrawReceiptsSweepDeps {
  contests: Pick<ContestRepository, 'findDrawReceiptsPendingIds'>;
  /** The sweep's timer starts each draw's receipts (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  logger?: FastifyBaseLogger;
}

export class DrawReceiptsSweep implements DueNotifications {
  constructor(private readonly deps: DrawReceiptsSweepDeps) {}

  /** Queues the receipt emails of each Sweepstakes draw that still owes them. */
  async queueDue(): Promise<void> {
    const contestIds = await this.deps.contests.findDrawReceiptsPendingIds();
    if (contestIds.length === 0) return;
    const queuedCount = await this.deps.jobs.enqueueAll(contestIds.map((contestId) => sweepstakesDrawReceiptsJob(this.deps.jobs, contestId)));
    this.deps.logger?.debug({ action: 'email.drawReceipts.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Sweepstakes receipts sweep queued its draws');
  }
}

/**
 * Sweepstakes receipts (#867), sent by jobs its clock-driven sweep (`DRAW_RECEIPTS`) queues rather
 * than in the draw's request (#1171). A draw marks itself as owing its entries their receipts;
 * each sweep queues one SWEEPSTAKES_DRAW_RECEIPTS job per marked draw (#2853), and each job sends
 * that one draw's receipts and clears its mark. A receipt may so arrive up to one sweep, five
 * minutes, after the draw.
 *
 * Each receipt is sent once: its outbox idempotency key is the entry, the event and the draw's
 * time (#1362), so a job that sends and then fails to clear a mark sends nothing new the next
 * time. A draw whose receipts could not be queued keeps its mark and the next sweep queues it
 * again, until it has failed `DRAW_RECEIPTS_MAX_ATTEMPTS` times (#1361): a failure that outlasts
 * an hour of sweeps is not passing, so its mark is cleared with a warning rather than retried
 * forever. A draw whose dealt slot has lost its event can never send, so it is cleared on sight.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { DueNotifications } from '../notifications/due-notifications-scheduler';
import type { SelectionService } from './service';
import { JobErrorType } from '@poolmaster/shared/domain';
import { errorMessage } from '../../core/error-message';
import { keepWhateverTheOutcome } from '../../core/unit-of-work';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { sweepstakesDrawReceiptsJob } from './draw-receipts-job';

/** The most receipts tries a draw is given: twelve five-minute sweeps, an hour (#1361). */
const DRAW_RECEIPTS_MAX_ATTEMPTS = 12;

export interface DrawReceiptsDeps {
  contests: Pick<ContestRepository, 'findDrawReceiptsPendingIds' | 'findDrawReceiptsPendingOf' | 'clearDrawReceiptsPending' | 'recordDrawReceiptsFailed'>;
  selections: Pick<SelectionService, 'sendDrawReceipts'>;
  /** Where the sweep queues each draw's receipts (#2853). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  logger?: FastifyBaseLogger;
}

export class DrawReceipts implements DueNotifications {
  constructor(private readonly deps: DrawReceiptsDeps) {}

  /**
   * The sweep: queues one SWEEPSTAKES_DRAW_RECEIPTS job per draw still owing receipts (#2853), in
   * one insert, and sends none itself. A draw whose job is still waiting queues nothing more.
   */
  async queueDue(): Promise<void> {
    const contestIds = await this.deps.contests.findDrawReceiptsPendingIds();
    if (contestIds.length === 0) return;
    // The receipts sweep's timer starts each draw's receipts (a sweep holds the job starter, #3152).
    const queuedCount = await this.deps.jobs.enqueueAll(contestIds.map((contestId) => sweepstakesDrawReceiptsJob(this.deps.jobs, contestId)));
    this.deps.logger?.debug({ action: 'email.drawReceipts.swept', data: { dueCount: contestIds.length, queuedCount } }, 'Sweepstakes receipts sweep queued its draws');
  }

  /**
   * One draw's receipts, the SWEEPSTAKES_DRAW_RECEIPTS job (#2853). A draw no longer owing them
   * leaves no row. A send that fails counts one more failed try and throws, and its handler
   * (`sweepstakesDrawReceiptsJobHandler`) fails the job for good: the sweep is the retry, five
   * minutes later while the draw still owes them, until the most tries a draw is given, when its
   * mark is cleared with a warning.
   */
  async sendForContest(contestId: string): Promise<BackgroundJobAnswer> {
    const pending = await this.deps.contests.findDrawReceiptsPendingOf(contestId);
    if (pending === null) return DISCARD_BACKGROUND_JOB;
    const { sportEventId, failedAttempts } = pending;
    if (sportEventId === null) {
      await this.deps.contests.clearDrawReceiptsPending([contestId]);
      this.deps.logger?.warn({
        action: 'email.drawReceipts.abandoned',
        data: { contestId, sportEventId },
      }, 'Gave up on a sweepstakes draw\'s receipts: its dealt slot no longer has an event');
      return { changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome: 'abandoned' } };
    }
    try {
      await this.deps.selections.sendDrawReceipts({ contestId, sportEventId });
    } catch (error) {
      const attempts = failedAttempts + 1;
      if (attempts >= DRAW_RECEIPTS_MAX_ATTEMPTS) {
        await this.deps.contests.clearDrawReceiptsPending([contestId]);
        this.deps.logger?.warn({
          action: 'email.drawReceipts.abandoned',
          data: { contestId, sportEventId, failedAttempts: attempts, error: errorMessage(error) },
        }, 'Gave up on a sweepstakes draw\'s receipts after the most tries a draw is given');
        return { changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome: 'abandoned', failedAttempts: attempts } };
      }
      // Kept whether the throw below rolls the job's other writes back or a caller catches it (#3005, #3250).
      await keepWhateverTheOutcome(() => this.deps.contests.recordDrawReceiptsFailed([contestId]));
      this.deps.logger?.error({
        action: 'email.drawReceipts.failed',
        data: { contestId, sportEventId, failedAttempts: attempts, error: errorMessage(error) },
      }, 'Failed to queue a sweepstakes draw\'s receipts; the next sweep tries again');
      throw error;
    }
    await this.deps.contests.clearDrawReceiptsPending([contestId]);
    this.deps.logger?.info({ action: 'email.drawReceipts.sent', data: { contestId } }, 'Queued a sweepstakes draw\'s receipts');
    return { changedCount: 1, result: { outcome: 'sent' } };
  }
}

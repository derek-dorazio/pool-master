/**
 * Sweepstakes receipts (#867), sent by their clock-driven sweep (`DRAW_RECEIPTS`) rather than in
 * the draw's request (#1171). A draw marks itself as owing its entries their receipts; each sweep,
 * under the sweep's job lock, sends every marked draw's receipts and clears the marks. A receipt may so arrive up
 * to one sweep, five minutes, after the draw.
 *
 * Each receipt is sent once: its outbox idempotency key is the entry, the event and the draw's
 * time (#1362), so a sweep that sends and then fails to clear a mark sends nothing new the next
 * time. A draw whose receipts could not be queued keeps its mark and the next sweep tries again,
 * until it has failed `DRAW_RECEIPTS_MAX_ATTEMPTS` sweeps (#1361): a failure that outlasts an hour
 * of sweeps is not passing, so its mark is cleared with a warning rather than retried forever. A
 * draw whose dealt slot has lost its event can never send, so it is cleared on sight.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository } from '@poolmaster/shared/db';
import type { DueNotifications } from '../notifications/due-notifications-scheduler';
import type { SelectionService } from './service';
import { errorMessage } from '../../core/error-message';

/** The most receipts sweeps a draw is given: twelve five-minute sweeps, an hour (#1361). */
export const DRAW_RECEIPTS_MAX_ATTEMPTS = 12;

export interface DrawReceiptsDeps {
  contests: Pick<ContestRepository, 'findDrawReceiptsPending' | 'clearDrawReceiptsPending' | 'recordDrawReceiptsFailed'>;
  selections: Pick<SelectionService, 'sendDrawReceipts'>;
  logger?: FastifyBaseLogger;
}

export class DrawReceipts implements DueNotifications {
  constructor(private readonly deps: DrawReceiptsDeps) {}

  async queueDue(): Promise<void> {
    const pending = await this.deps.contests.findDrawReceiptsPending();
    if (pending.length === 0) return;
    const sent: string[] = [];
    const abandoned: string[] = [];
    const failed: string[] = [];
    // A draw is one contest's: its context is the contest's own, read once for all its entries.
    // Draws are a commissioner's press, so a sweep finds few.
    for (const { contestId, sportEventId, failedAttempts } of pending) {
      if (sportEventId === null) {
        abandoned.push(contestId);
        this.deps.logger?.warn({
          action: 'email.drawReceipts.abandoned',
          data: { contestId, sportEventId },
        }, 'Gave up on a sweepstakes draw\'s receipts: its dealt slot no longer has an event');
        continue;
      }
      try {
        await this.deps.selections.sendDrawReceipts({ contestId, sportEventId });
        sent.push(contestId);
      } catch (error) {
        const attempts = failedAttempts + 1;
        if (attempts >= DRAW_RECEIPTS_MAX_ATTEMPTS) {
          abandoned.push(contestId);
          this.deps.logger?.warn({
            action: 'email.drawReceipts.abandoned',
            data: { contestId, sportEventId, failedAttempts: attempts, error: errorMessage(error) },
          }, 'Gave up on a sweepstakes draw\'s receipts after the most sweeps a draw is given');
          continue;
        }
        failed.push(contestId);
        this.deps.logger?.error({
          action: 'email.drawReceipts.failed',
          data: { contestId, sportEventId, failedAttempts: attempts, error: errorMessage(error) },
        }, 'Failed to queue a sweepstakes draw\'s receipts; the next sweep tries again');
      }
    }
    await this.deps.contests.clearDrawReceiptsPending([...sent, ...abandoned]);
    await this.deps.contests.recordDrawReceiptsFailed(failed);
    this.deps.logger?.info({
      action: 'email.drawReceipts.sent',
      data: { contestIds: sent, failedCount: failed.length, abandonedCount: abandoned.length },
    }, 'Queued sweepstakes draws\' receipts');
  }
}

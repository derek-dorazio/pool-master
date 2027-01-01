/**
 * Email retention (#1175): the outbox keeps a row for every email, sent or not, and its content
 * is cleared after its kept days (EmailSender). The nightly cleanup deletes the rows themselves
 * once they are `keptDays` old (`kept.operatorRowsDays`, whose floor the system config holds). A row must outlive every "already told?" check that
 * reads it, or a sweep would send its email again. The longest is the plan preview's 30-day
 * reminder, checked daily until the 7-day one is due: about 22 days after its row is written.
 * Shorten this below that and leagues are reminded again.
 */

import type { EmailMessageRepository } from '@poolmaster/shared/db';
import { deleteInBatches, type NightlyCleanupStep } from '../../core/nightly-cleanup';
import { DAY_MS } from '@poolmaster/shared/domain';


export class EmailMessageRetention implements NightlyCleanupStep {
  readonly name = 'emailMessages';

  constructor(
    private readonly messages: Pick<EmailMessageRepository, 'deleteBatchCreatedBefore'>,
    private readonly keptDays: number,
    private readonly batchSize: number,
  ) {}

  /**
   * Deletes the outbox rows created more than `keptDays` before `now`, for the
   * nightly cleanup; answers how many.
   */
  purge(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.keptDays * DAY_MS);
    return deleteInBatches((limit) => this.messages.deleteBatchCreatedBefore(cutoff, limit), this.batchSize);
  }
}

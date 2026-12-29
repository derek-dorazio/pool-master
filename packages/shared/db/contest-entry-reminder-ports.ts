import type { BackgroundJobRequest } from '../domain/background-jobs';

/** One press of a commissioner's "Send reminder" (#4109), as its job reads it. */
export interface ContestEntryReminderSendRow {
  id: string;
  contestId: string;
  contestSeasonSlotId: string;
}

/** One press to write: its row, and the job that emails it, written together. */
export interface ContestEntryReminderSendWrite extends ContestEntryReminderSendRow {
  sentAt: Date;
  sentByUserId: string;
}

/**
 * The entry reminders commissioners sent by hand (#4109).
 * Don't use for: the automatic reminders, which the outbox records (`EmailMessageRepository`).
 */
export interface ContestEntryReminderSendRepository {
  /** Takes the contest's row lock, so two presses take turns and the second reads the first's row. Ask it first in the unit of work. */
  lockContest(contestId: string): Promise<void>;

  /**
   * When the slot's newest manual reminder was sent; null when none was.
   * Called by: the contest page's offer, and the send under the contest's lock.
   */
  findNewestSentAt(contestId: string, contestSeasonSlotId: string): Promise<Date | null>;

  /** One send, for its job; null once its contest is gone. */
  findById(contestEntryReminderSendId: string): Promise<ContestEntryReminderSendRow | null>;

  /** Writes a press and queues its job, in the unit of work the contest's lock is held in. */
  record(send: ContestEntryReminderSendWrite, jobs: readonly BackgroundJobRequest[]): Promise<void>;
}

/**
 * #1735 — how often a feed's moves of one event's start are told to members. A feed that keeps
 * moving an event (a vendor flapping between two times) would send a change email on every sweep.
 * The move is always written, so slots, Games and picks deadlines follow the feed; only the email
 * waits: once members are told of a move, the feed's next move inside EMAIL_CONFIG's
 * `rescheduleNoticeGapHours` sends none. Whether they were told is read from the outbox's typed
 * columns (`EmailMessage.sportEventId`, `eventChangeKind`), queued, sent or skipped alike. Once
 * the feed leaves the start where it is, the start it settled on is told, from the one members
 * were last told (`eventStartsAt`), so a held move never leaves them believing an older start.
 */

import type { EmailMessageRepository } from '@poolmaster/shared/db';
import { ContestEventChangeKind } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';

const HOUR_MS = 3_600_000;

export interface RescheduleNoticeGapDeps {
  messages: Pick<EmailMessageRepository, 'findEventsToldOfChangeSince' | 'findLastToldStarts'>;
  readConfig: () => Pick<EmailConfig, 'rescheduleNoticeGapHours'>;
  now: () => Date;
}

export class RescheduleNoticeGap {
  constructor(private readonly deps: RescheduleNoticeGapDeps) {}

  /** Which of the events members were told moved within the gap, in one read; none asked, no read. */
  async toldRecently(sportEventIds: readonly string[]): Promise<Set<string>> {
    if (sportEventIds.length === 0) return new Set();
    const since = new Date(this.deps.now().getTime() - this.deps.readConfig().rescheduleNoticeGapHours * HOUR_MS);
    return this.deps.messages.findEventsToldOfChangeSince({ sportEventIds, eventChangeKind: ContestEventChangeKind.RESCHEDULED, since });
  }

  /**
   * The start each event was last told it moved to; an event never told of a move is absent. A
   * move the gap held back leaves the event's start apart from it until members are told.
   */
  async lastToldStarts(sportEventIds: readonly string[]): Promise<Map<string, Date>> {
    return this.deps.messages.findLastToldStarts(sportEventIds);
  }
}

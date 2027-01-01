/**
 * The root admin's test email (#910): one fixed email to one address, recorded and sent like any
 * other, so the overall switch, "Only send to", the suppression list and the provider are all
 * exercised. It wakes this task's sender, when it runs one (#1186), and waits a few seconds for
 * this email's first try, so the Email settings can show what happened; it never waits for the
 * rest of the queue.
 */
import type { Clock } from '../../core/clock';
import type { EmailMessageRepository, UnitOfWork, UserRepository } from '@poolmaster/shared/db';
import { NO_EMAIL_SUBJECT, EmailMessageStatus, EmailTemplateKey, type EmailMessage, formatPersonName } from '@poolmaster/shared/domain';
import type { EmailSender } from './email-sender';
import type { EmailService } from './email-service';

/** How long the request waits for the test email's first try, well inside the load balancer's idle timeout. */

export interface EmailTestServiceOptions {
  email: Pick<EmailService, 'send'>;
  /** This task's sender; absent on an API-only task, whose emails a worker's sender polls for. */
  sender?: Pick<EmailSender, 'wake'>;
  messages: Pick<EmailMessageRepository, 'findById'>;
  users: Pick<UserRepository, 'findById'>;
  /** POOLMASTER_ENVIRONMENT, named in the email. */
  environment: string;
  /** Queues the email in a unit of work of its own, committed before the wait for the sender's try (#3005). */
  unitOfWork: UnitOfWork;
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** How many times, and how often, the email is looked at for its first try. */
  settle: { polls: number; pollMs: number };
}

/** Not yet tried: queued with no attempt, or claimed by a sender (this task's or another's). */
function awaitingFirstTry(message: EmailMessage): boolean {
  return message.status === EmailMessageStatus.SENDING
    || (message.status === EmailMessageStatus.QUEUED && message.attempts === 0);
}

/** Sends the root admin's test email through the normal send path. */
export class EmailTestService {
  private readonly now: Clock;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: EmailTestServiceOptions) {
    this.now = options.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /**
   * Sends the test email for root admin `requestedByUserId` and returns it once its first try is
   * done, or as it stands once `settle`'s looks are spent (SENDING or QUEUED) if no try finished by then.
   */
  async send(to: string, requestedByUserId: string): Promise<EmailMessage> {
    const requestedAt = this.now();
    const admin = await this.options.users.findById(requestedByUserId);
    const requestedBy = admin ? formatPersonName(admin) : 'A root admin';
    // Committed before the wait: until then the sender cannot see the email to send it.
    const message = await this.options.unitOfWork.run(() => this.options.email.send(EmailTemplateKey.EMAIL_TEST, {
      to: { email: to },
      // Each press is its own email.
      about: NO_EMAIL_SUBJECT,
      data: { environment: this.options.environment, requestedBy, requestedAt },
    }));
    if (message.status !== EmailMessageStatus.QUEUED) return message;
    this.options.sender?.wake();
    let current = message;
    for (let poll = 0; poll < this.options.settle.polls && awaitingFirstTry(current); poll++) {
      await this.sleep(this.options.settle.pollMs);
      // poolmaster-allow-query-in-loop: bounded by settle.polls, one test email
      current = await this.options.messages.findById(message.id) ?? current;
    }
    return current;
  }
}

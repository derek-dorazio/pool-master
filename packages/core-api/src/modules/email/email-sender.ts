/**
 * The email outbox's sender (#844): claims due emails and hands each to the transport, no faster
 * than EMAIL_CONFIG's rate. It runs in every core-api task but an `api` one (#1186); the claim
 * skips rows another task holds, so two tasks never send the same email. A queued email wakes
 * it, and a timer catches retries, anything a wake missed and email an `api` task queued.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailMessageRepository, EmailTemplateDefinitionReader } from '@poolmaster/shared/db';
import { EmailSkipReason, type EmailMessage, EmailMessageStatus, type EmailTemplateKey } from '@poolmaster/shared/domain';
import { emailSwitchedOffReason, mayReceive } from './email-settings';
import { MailDeliveryError, MailDeliveryThrottledError, TRANSPORT_SEND_LIMIT_MS, type MailDeliveryMessage, type MailDeliveryProvider, type MailDeliveryResult } from './mail-delivery';
import { errorMessageWithCause } from '../../core/error-message';
import { outsideRequest } from '../../core/request-scope';
import { afterCommit, writesCommitOneByOne } from '../../core/unit-of-work';

/** How long after each failed try the next one is due: 1, 5 and 30 minutes, then FAILED. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/**
 * A claim lapses after this, so an email a stopped task held is sent by another. It is five times
 * `TRANSPORT_SEND_LIMIT_MS`, where a send is cut off (#3052), so a send is always cut off long
 * before its claim lapses and never overlaps the next claim's try of the same email.
 */
const EMAIL_CLAIM_MS = 5 * TRANSPORT_SEND_LIMIT_MS;
/** A throttled email is tried again this soon, without counting the try. */
const THROTTLED_DELAY_MS = 10_000;
const SECOND_MS = 1000;
/**
 * Subjects and bodies are cleared this long after an email is created; the row stays. Nearly
 * every email is about something happening now or within days, so a week is enough to answer
 * what an email said.
 */
const CONTENT_KEPT_MS = 7 * 24 * 60 * 60_000;
const CONTENT_SWEEP_EVERY_MS = 60 * 60_000;
/**
 * Each hourly sweep clears the emails that crossed CONTENT_KEPT_MS in the last week, not every
 * email ever created before it (#1175): the ones older than the window were cleared by earlier
 * sweeps, and the window keeps the sweep on the `created_at` index. A week covers any outage.
 */
const CONTENT_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60_000;

const EACH_WRITE_COMMITS_ALONE = 'email sender: each claim and mark is one statement around a send to the mail provider';

export interface EmailSenderOptions {
  /** What each system email is (#4441): how long it may still go out, and whether its content is kept. */
  emailTemplateDefinitions: EmailTemplateDefinitionReader;
  messages: Pick<
    EmailMessageRepository,
    'claimDue' | 'markSent' | 'markRetry' | 'markThrottled' | 'markSkipped' | 'markFailed' | 'clearContentCreatedBetween'
  >;
  transport: MailDeliveryProvider;
  readConfig: () => EmailConfig;
  logger?: FastifyBaseLogger;
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** How often the timer looks for due email; an email queued on this task is sent at once. */
  tickMs: number;
}

export class EmailSender {
  private timer?: ReturnType<typeof setInterval>;
  private draining?: Promise<void>;
  /** Counts wakes, so a drain can tell whether one came while it was sending. */
  private wakes = 0;
  private lastContentSweepAt?: number;
  private readonly now: Clock;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Emails with a send-by window, claimed ahead of the rest so a backlog never holds them. */
  private readonly timeCriticalKeys: readonly EmailTemplateKey[];

  constructor(private readonly options: EmailSenderOptions) {
    this.now = options.now;
    this.timeCriticalKeys = options.emailTemplateDefinitions.allDefinitions()
      .filter((template) => template.sendWithinMs !== null)
      .map((template) => template.code);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /**
   * Begins sending due outbox emails from this server task, at once and then on a timer. Called at
   * server start; a second call does nothing.
   */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.drain(); }, this.options.tickMs);
    this.timer.unref();
    void this.drain();
    this.options.logger?.info({ action: 'email.sender.start' }, 'Email sender started');
  }

  /** Ends the sending timer on this server task, for shutdown. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * An email was queued: send it now rather than at the next tick. Queued inside a unit of work,
   * the drain waits for its commit, since until then no other connection can claim the email.
   */
  wake(): void {
    afterCommit(() => { void this.drain(); });
  }

  /**
   * Sends every due email and resolves once none is left. A wake during a drain makes it look
   * again before it ends, so an email queued meanwhile is not left for the next tick. Never
   * rejects: a failure is logged and the next tick tries again.
   *
   * A drain a request wakes runs outside that request: it is shared by every later wake, and
   * neither the request's read memo nor its query count is its own (#1244).
   */
  drain(): Promise<void> {
    this.wakes++;
    if (this.draining) return this.draining;
    // Each claim and mark commits alone: a send to the mail provider sits between them, and no
    // outside call runs inside a unit of work (#3005).
    this.draining = outsideRequest(() => writesCommitOneByOne(EACH_WRITE_COMMITS_ALONE, () => this.run()));
    return this.draining;
  }

  private async run(): Promise<void> {
    try {
      // The sweep goes first: a wake during it is then seen by the loop below, where after the
      // loop it would find this drain finishing and be lost until the next tick.
      await this.clearOldContent();
      let wakesSeen: number;
      do {
        wakesSeen = this.wakes;
        await this.sendDue();
      } while (this.wakes !== wakesSeen);
    } catch (err) {
      this.options.logger?.error({
        action: 'email.sender.failure',
        data: { error: errorMessageWithCause(err) },
      }, 'Email sender pass failed; the next tick tries again');
    } finally {
      // Cleared in the same step as the last wake check, so a later wake starts a new drain.
      this.draining = undefined;
    }
  }

  /** One batch of at most the configured rate a second, until a batch comes back short. */
  private async sendDue(): Promise<void> {
    for (;;) {
      const config = this.options.readConfig();
      const rate = config.sendRatePerSecond;
      const startedAt = this.now().getTime();
      // poolmaster-allow-query-in-loop: one claim per batch of up to the send rate, not per email
      const batch = await this.options.messages.claimDue({
        now: new Date(startedAt),
        limit: rate,
        claimUntil: new Date(startedAt + EMAIL_CLAIM_MS),
        firstTemplateKeys: this.timeCriticalKeys,
      });
      await Promise.all(batch.map((message) => this.sendOne(message, config)));
      if (batch.length < rate) return;
      const elapsed = this.now().getTime() - startedAt;
      if (elapsed < SECOND_MS) await this.sleep(SECOND_MS - elapsed);
    }
  }

  private async sendOne(message: EmailMessage, config: EmailConfig): Promise<void> {
    const refs = logRefs(message);
    try {
      // An admin may switch email off or tighten "Only send to" while it waits here; either stops
      // it as it would a new one (#1503, #1512).
      const stopped = emailSwitchedOffReason(config, this.options.emailTemplateDefinitions.definitionOf(message.templateKey))
        ?? (mayReceive(message.recipientEmail, config, this.options.transport.providerName)
          ? undefined
          : EmailSkipReason.NOT_ALLOWED_IN_ENVIRONMENT);
      if (stopped) {
        if (!await this.marked(message, EmailMessageStatus.SKIPPED, this.options.messages.markSkipped(message, stopped))) return;
        this.options.logger?.info({
          action: 'email.sender.skip',
          data: { ...refs, reason: stopped },
        }, 'Email settings changed after it was queued so it may no longer go; skipped sending it');
        return;
      }
      if (this.isPastSendBy(message, this.now().getTime())) {
        await this.giveUpLate(message);
        return;
      }
      if (message.attempts > MAX_ATTEMPTS) {
        // Only a claim that lapsed again and again gets here: each task holding it stopped mid-send.
        if (!await this.marked(message, EmailMessageStatus.FAILED, this.options.messages.markFailed(message, {
          error: 'Gave up: every claim on this email lapsed',
          clearContent: this.carriesSecret(message),
        }))) return;
        this.options.logger?.error({ action: 'email.sender.abandoned', data: refs }, 'Gave up on an email whose claims kept lapsing');
        return;
      }
      if (message.subject === undefined || message.textBody === undefined || message.htmlBody === undefined) {
        if (!await this.marked(message, EmailMessageStatus.FAILED, this.options.messages.markFailed(message, {
          error: 'Content was cleared before it was sent',
          clearContent: false,
        }))) return;
        this.options.logger?.error({ action: 'email.sender.noContent', data: refs }, 'Email content was cleared before it was sent');
        return;
      }
      const result = await this.sendWithinLimit({
        from: { name: message.fromName, address: message.fromAddress },
        to: message.recipientEmail,
        subject: message.subject,
        text: message.textBody,
        html: message.htmlBody,
        listUnsubscribeUrl: message.listUnsubscribeUrl,
        metadata: {
          templateKey: message.templateKey,
          leagueId: message.leagueId,
          contestId: message.contestId,
          entryId: message.entryId,
          invitationId: message.invitationId,
        },
      });
      if (!await this.marked(message, EmailMessageStatus.SENT, this.options.messages.markSent(message, {
        providerMessageId: result.messageId,
        sentAt: this.now(),
        clearContent: this.carriesSecret(message),
      }))) return;
      this.options.logger?.info({
        action: 'email.sender.sent',
        data: { ...refs, attempts: message.attempts },
      }, 'Sent email');
    } catch (err) {
      await this.recordFailure(message, err);
    }
  }

  /**
   * The transport's send, cut off at `TRANSPORT_SEND_LIMIT_MS` (#3052): the cut-off aborts the
   * transport's request and fails the try, which takes the retry path under this claim, while the
   * claim still holds. A transport that does not stop on the abort is still not waited for.
   */
  private async sendWithinLimit(mail: MailDeliveryMessage): Promise<MailDeliveryResult> {
    const cutOff = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new MailDeliveryError(`The mail transport did not answer within ${String(TRANSPORT_SEND_LIMIT_MS)} ms`, this.options.transport.providerName);
        cutOff.abort(error);
        reject(error);
      }, TRANSPORT_SEND_LIMIT_MS);
    });
    try {
      return await Promise.race([this.options.transport.send(mail, cutOff.signal), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** An email whose content is a secret (a reset link) keeps no copy once it is sent or given up on. */
  private carriesSecret(message: EmailMessage): boolean {
    return !this.options.emailTemplateDefinitions.definitionOf(message.templateKey).keepsContent;
  }

  /** Whether `at` is past the time the email may still go out (its template's send-by window). */
  private isPastSendBy(message: EmailMessage, at: number): boolean {
    const { sendWithinMs } = this.options.emailTemplateDefinitions.definitionOf(message.templateKey);
    return sendWithinMs !== null && at > message.createdAt.getTime() + sendWithinMs;
  }

  /** FAILED, neither sent nor retried, once its send-by window has passed. */
  private async giveUpLate(message: EmailMessage): Promise<void> {
    if (!await this.marked(message, EmailMessageStatus.FAILED, this.options.messages.markFailed(message, {
      error: 'Not sent within its send-by window',
      clearContent: this.carriesSecret(message),
    }))) return;
    this.options.logger?.warn({
      action: 'email.sender.expired',
      data: { ...logRefs(message), attempts: message.attempts },
    }, 'Gave up on an email past its send-by window');
  }

  private async recordFailure(message: EmailMessage, err: unknown): Promise<void> {
    const refs = logRefs(message);
    const error = errorMessageWithCause(err);
    const now = this.now().getTime();
    try {
      if (err instanceof MailDeliveryThrottledError) {
        if (this.isPastSendBy(message, now + THROTTLED_DELAY_MS)) {
          await this.giveUpLate(message);
          return;
        }
        if (!await this.marked(message, EmailMessageStatus.QUEUED, this.options.messages.markThrottled(message, new Date(now + THROTTLED_DELAY_MS)))) return;
        this.options.logger?.warn({ action: 'email.sender.throttled', data: refs }, 'Email transport throttled; trying again shortly');
        return;
      }
      // The delay before the next try, none once every retry is spent.
      const retryDelay = RETRY_DELAYS_MS[message.attempts - 1];
      if (retryDelay !== undefined) {
        if (this.isPastSendBy(message, now + retryDelay)) {
          await this.giveUpLate(message);
          return;
        }
        if (!await this.marked(message, EmailMessageStatus.QUEUED, this.options.messages.markRetry(message, { nextAttemptAt: new Date(now + retryDelay), error }))) return;
        this.options.logger?.warn({
          action: 'email.sender.retry',
          data: { ...refs, attempts: message.attempts, retryInMs: retryDelay, error },
        }, 'Email send failed; it will be tried again');
        return;
      }
      if (!await this.marked(message, EmailMessageStatus.FAILED, this.options.messages.markFailed(message, { error, clearContent: this.carriesSecret(message) }))) return;
      this.options.logger?.error({
        action: 'email.sender.failed',
        data: { ...refs, attempts: message.attempts, error },
      }, 'Email send failed on its last try; it will not be sent');
    } catch (recordErr) {
      // The claim lapses and the email is tried again.
      this.options.logger?.error({
        action: 'email.sender.recordFailure',
        data: { ...refs, error, recordError: errorMessageWithCause(recordErr) },
      }, 'Could not record an email send failure');
    }
  }

  /**
   * Whether an outcome mark landed (#3021). A sender whose claim lapsed while it sent was overtaken
   * by another claim, which owns the email's outcome now, or the email was deleted meanwhile: its
   * mark writes nothing, and this logs it rather than failing, so the newer claim's outcome stands.
   */
  private async marked(message: EmailMessage, outcome: EmailMessageStatus, mark: Promise<boolean>): Promise<boolean> {
    if (await mark) return true;
    this.options.logger?.warn({
      action: 'email.sender.claimLost',
      data: { ...logRefs(message), attempts: message.attempts, outcome },
    }, 'This claim no longer holds the email (another sender claimed it after this claim lapsed, or it was deleted); its outcome was not written');
    return false;
  }

  private async clearOldContent(): Promise<void> {
    const now = this.now().getTime();
    if (this.lastContentSweepAt !== undefined && now - this.lastContentSweepAt < CONTENT_SWEEP_EVERY_MS) return;
    this.lastContentSweepAt = now;
    // A failed sweep is logged and left to the next hour; it never holds up this pass's sends.
    try {
      const before = now - CONTENT_KEPT_MS;
      const cleared = await this.options.messages.clearContentCreatedBetween(new Date(before - CONTENT_SWEEP_WINDOW_MS), new Date(before));
      if (cleared > 0) {
        this.options.logger?.info({ action: 'email.sender.contentCleared', data: { cleared } }, 'Cleared the content of old emails');
      }
    } catch (err) {
      this.options.logger?.error({
        action: 'email.sender.sweepFailure',
        data: { error: errorMessageWithCause(err) },
      }, 'Could not clear the content of old emails; the next sweep tries again');
    }
  }
}

/** Ids only: never the address or the content. */
function logRefs(message: EmailMessage) {
  return {
    emailMessageId: message.id,
    templateKey: message.templateKey,
    leagueId: message.leagueId ?? null,
    contestId: message.contestId ?? null,
    entryId: message.entryId ?? null,
    invitationId: message.invitationId ?? null,
  };
}

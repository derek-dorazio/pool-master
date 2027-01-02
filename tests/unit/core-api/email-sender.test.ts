import { EmailMessageStatus, NO_EMAIL_SUBJECT } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailMessageRecord } from '@poolmaster/shared/db';
import {
  EMAIL_SETTINGS,
  EmailSender,
  MailDeliveryError,
  MailDeliveryThrottledError,
  type MailDeliveryMessage,
  type MailDeliveryProvider,
} from '../../../packages/core-api/src/modules/email';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { TEST_EMAIL_TUNING } from '../../support/system-config';

type QueuedRecord = Extract<EmailMessageRecord, { status: 'QUEUED' }>;

const START = new Date('2026-10-22T12:00:00.000Z').getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A clock the test moves; `sleep` moves it too, so the rate limit's waits are visible. */
function clock() {
  let now = START;
  const sleeps: number[] = [];
  return {
    now: () => new Date(now),
    advance: (ms: number) => { now += ms; },
    sleep: (ms: number) => { sleeps.push(ms); now += ms; return Promise.resolve(); },
    sleeps,
  };
}

function queued(index: number, overrides: Partial<QueuedRecord> = {}): QueuedRecord {
  return {
    templateKey: 'LEAGUE_JOIN_SUCCESS',
    recipientUserId: `user-${String(index)}`,
    recipientEmail: `member${String(index)}@gmail.com`,
    leagueId: 'league-1',
    about: NO_EMAIL_SUBJECT,
    fromName: 'Office League',
    fromAddress: 'office24@qa.example.com',
    status: 'QUEUED',
    subject: 'Welcome to Office League',
    textBody: `Hello member ${String(index)}`,
    htmlBody: `<p>Hello member ${String(index)}</p>`,
    dueAt: new Date(START),
    ...overrides,
  };
}

/** A password reset: a template with a 10-minute send-by window and content it doesn't keep. */
const RESET = {
  templateKey: 'PASSWORD_RESET' as const,
  leagueId: undefined,
  fromName: 'Primetime Commissioner',
  fromAddress: 'noreply@qa.example.com',
};

function recordingTransport(fail?: (message: MailDeliveryMessage) => Error | undefined) {
  const sent: MailDeliveryMessage[] = [];
  const transport: MailDeliveryProvider = {
    providerName: 'ses',
    send: (message) => {
      const error = fail?.(message);
      if (error) return Promise.reject(error);
      sent.push(message);
      return Promise.resolve({ provider: 'ses', messageId: `ses-${String(sent.length)}` });
    },
  };
  return { transport, sent };
}

function sender(options: {
  outbox: InMemoryEmailMessages;
  transport: MailDeliveryProvider;
  time: ReturnType<typeof clock>;
  config?: Partial<EmailConfig>;
  logger?: ReturnType<typeof fakeLogger>;
}) {
  return new EmailSender({ emailTemplateDefinitions,
    delivery: options.outbox,
    messages: options.outbox,
    transport: options.transport,
    readConfig: () => ({ ...EMAIL_SETTINGS.defaults('prod'), ...options.config }),
    logger: options.logger ?? fakeLogger(),
    now: options.time.now,
    sleep: options.time.sleep,
    tuning: TEST_EMAIL_TUNING.sender,
  });
}

describe('email sender', () => {
  it('sends each due email as stored, from its sender to its one recipient, and records it sent with the transport\'s id', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time }).drain();

    expect(sent).toEqual([{
      from: { name: 'Office League', address: 'office24@qa.example.com' },
      to: 'member1@gmail.com',
      subject: 'Welcome to Office League',
      text: 'Hello member 1',
      html: '<p>Hello member 1</p>',
      metadata: {
        templateKey: 'LEAGUE_JOIN_SUCCESS',
        leagueId: 'league-1',
        contestId: undefined,
        entryId: undefined,
        invitationId: undefined,
      },
    }]);
    expect(outbox.rows[0]).toMatchObject({ status: 'SENT', providerMessageId: 'ses-1', attempts: 1, nextAttemptAt: undefined });
    expect(outbox.rows[0].sentAt).toEqual(new Date(START));
  });

  it('clears a password reset\'s content once it is sent or given up on, and keeps other emails\' content', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    const reset = { templateKey: 'PASSWORD_RESET' as const, leagueId: undefined, fromName: 'Primetime Commissioner', fromAddress: 'noreply@qa.example.com' };
    await outbox.record(queued(1, { ...reset }));
    await outbox.record(queued(2, { ...reset }));
    await outbox.record(queued(3));
    const { transport } = recordingTransport((message) => (
      message.to === 'member2@gmail.com' ? new MailDeliveryError('SES email submission failed', 'ses', new Error('Message rejected')) : undefined
    ));
    const emailSender = sender({ outbox, transport, time });

    await emailSender.drain();
    for (const delay of [1, 5, 30]) {
      time.advance(delay * MINUTE);
      await emailSender.drain();
    }

    expect(outbox.rows.map((row) => [row.templateKey, row.status, row.textBody !== undefined])).toEqual([
      ['PASSWORD_RESET', 'SENT', false],
      ['PASSWORD_RESET', 'FAILED', false],
      ['LEAGUE_JOIN_SUCCESS', 'SENT', true],
    ]);
  });

  it('leaves skipped emails and emails not yet due alone', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record({ ...queued(1), status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' });
    await outbox.record(queued(2, { dueAt: new Date(START + MINUTE) }));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time }).drain();

    expect(sent).toHaveLength(0);
    expect(outbox.rows.map((row) => row.status)).toEqual(['SKIPPED', 'QUEUED']);
  });

  it('skips, without sending, an email queued before an admin switched all email off', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time, config: { enabled: false } }).drain();

    expect(sent).toHaveLength(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'EMAIL_DISABLED', nextAttemptAt: undefined });
  });

  it('skips, without sending, an email queued before an admin switched that one email off, and still sends the others', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    await outbox.record(queued(2, { templateKey: 'LEAGUE_MEMBER_INVITE' }));
    const { transport, sent } = recordingTransport();
    const templates = { ...EMAIL_SETTINGS.defaults('prod').templates, LEAGUE_JOIN_SUCCESS: false };

    await sender({ outbox, transport, time, config: { templates } }).drain();

    expect(sent.map((message) => message.to)).toEqual(['member2@gmail.com']);
    expect(outbox.rows[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'TEMPLATE_DISABLED' });
    expect(outbox.rows[1]).toMatchObject({ status: 'SENT' });
  });

  it('skips, without sending, an email queued for an address an admin then left off "Only send to", and still sends to the addresses still on it', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    await outbox.record(queued(2, { recipientEmail: 'tester@poolmaster.dev' }));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time, config: { allowedRecipients: ['@poolmaster.dev'] } }).drain();

    expect(sent.map((message) => message.to)).toEqual(['tester@poolmaster.dev']);
    expect(outbox.rows[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT', nextAttemptAt: undefined });
    expect(outbox.rows[1]).toMatchObject({ status: 'SENT' });
  });

  it('skips, without sending, an email queued for a reserved domain when the transport is SES', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1, { recipientEmail: 'smoke@e2e.invalid' }));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time }).drain();

    expect(sent).toHaveLength(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT' });
  });

  it('sends no more than the configured rate a second, waiting out the rest of each second between batches', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    for (let index = 1; index <= 7; index++) await outbox.record(queued(index));
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time, config: { sendRatePerSecond: 3 } }).drain();

    expect(sent).toHaveLength(7);
    // Two full batches of three, each followed by the rest of its second; the short third batch ends the drain.
    expect(time.sleeps).toEqual([1000, 1000]);
  });

  it('retries a failed email 1, 5 and 30 minutes later, keeping the error, then marks it FAILED after the fourth try', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const { transport, sent } = recordingTransport(() => new MailDeliveryError('SES email submission failed', 'ses', new Error('Connection reset')));
    const logger = fakeLogger();
    const emailSender = sender({ outbox, transport, time, logger });

    const dueTimes: Array<number | undefined> = [];
    for (const wait of [0, MINUTE, 5 * MINUTE, 30 * MINUTE]) {
      time.advance(wait);
      await emailSender.drain();
      dueTimes.push(outbox.rows[0].nextAttemptAt?.getTime());
    }

    expect(sent).toHaveLength(0);
    expect(dueTimes).toEqual([START + MINUTE, START + 6 * MINUTE, START + 36 * MINUTE, undefined]);
    expect(outbox.rows[0]).toMatchObject({
      status: 'FAILED',
      attempts: 4,
      lastError: 'SES email submission failed: Connection reset',
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.sender.failed' }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('member1@gmail.com');
  });

  it('does not try a failed email again before its retry is due', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    let calls = 0;
    const { transport } = recordingTransport(() => { calls++; return new Error('down'); });
    const emailSender = sender({ outbox, transport, time });

    await emailSender.drain();
    time.advance(MINUTE - 1);
    await emailSender.drain();

    expect(calls).toBe(1);
  });

  it('puts a throttled email back a few seconds later without counting the try', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const { transport } = recordingTransport(() => new MailDeliveryThrottledError('ses'));

    await sender({ outbox, transport, time }).drain();

    expect(outbox.rows[0]).toMatchObject({ status: 'QUEUED', attempts: 0, nextAttemptAt: new Date(START + 10_000) });
  });

  it('gives up on a password reset whose next retry would land after its 10-minute link expires, clearing its content', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1, RESET));
    const { transport, sent } = recordingTransport(() => new MailDeliveryError('SES email submission failed', 'ses', new Error('Connection reset')));
    const logger = fakeLogger();
    const emailSender = sender({ outbox, transport, time, logger });

    const dueTimes: Array<number | undefined> = [];
    for (const wait of [0, MINUTE, 5 * MINUTE]) {
      time.advance(wait);
      await emailSender.drain();
      dueTimes.push(outbox.rows[0].nextAttemptAt?.getTime());
    }

    // Tried at +0, +1 and +6 minutes; the next retry would be at +36, long after the link died.
    expect(sent).toHaveLength(0);
    expect(dueTimes).toEqual([START + MINUTE, START + 6 * MINUTE, undefined]);
    expect(outbox.rows[0]).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      lastError: 'Not sent within its send-by window',
      subject: undefined,
      textBody: undefined,
      htmlBody: undefined,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.sender.expired' }),
      expect.any(String),
    );
  });

  it('gives up on a password reset still throttled when its 10-minute window ends, instead of retrying without limit', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1, RESET));
    const { transport, sent } = recordingTransport(() => new MailDeliveryThrottledError('ses'));
    const emailSender = sender({ outbox, transport, time });

    for (let tick = 0; tick < 70 && outbox.rows[0].status === 'QUEUED'; tick += 1) {
      await emailSender.drain();
      time.advance(10_000);
    }

    expect(sent).toHaveLength(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'FAILED', textBody: undefined });
    expect(outbox.rows[0].updatedAt.getTime()).toBeLessThanOrEqual(START + 10 * MINUTE);
  });

  it('does not send a password reset claimed after its window, such as one whose claims lapsed', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1, RESET));
    await outbox.claimDue({ now: new Date(START), limit: 10, claimUntil: new Date(START + 11 * MINUTE), firstTemplateKeys: [] });
    const { transport, sent } = recordingTransport();

    time.advance(11 * MINUTE);
    await sender({ outbox, transport, time }).drain();

    expect(sent).toHaveLength(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'FAILED', lastError: 'Not sent within its send-by window' });
  });

  it('claims a password reset ahead of a backlog of emails queued before it', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    for (let index = 1; index <= 15; index += 1) await outbox.record(queued(index));
    await outbox.record(queued(99, { ...RESET, dueAt: new Date(START + 1) }));
    time.advance(1);
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time, config: { sendRatePerSecond: 5 } }).drain();

    // The first batch (five a second) holds it; a batch is sent together, in no set order.
    expect(sent.slice(0, 5).map((email) => email.metadata.templateKey)).toContain('PASSWORD_RESET');
    expect(sent).toHaveLength(16);
  });

  it('sends an email whose claim lapsed because the task holding it stopped mid-send', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    await outbox.claimDue({ now: new Date(START), limit: 10, claimUntil: new Date(START + 5 * MINUTE), firstTemplateKeys: [] });
    const { transport, sent } = recordingTransport();
    const emailSender = sender({ outbox, transport, time });

    await emailSender.drain();
    expect(sent).toHaveLength(0);

    time.advance(5 * MINUTE);
    await emailSender.drain();
    expect(sent).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'SENT', attempts: 2 });
  });

  it('leaves an email another sender claimed and sent meanwhile as SENT when this sender\'s slow try fails, logging the lost claim instead of a retry', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const logger = fakeLogger();
    // The transport is slow: by the time it fails, this claim lapsed and another sender claimed the email and sent it.
    const transport: MailDeliveryProvider = {
      providerName: 'ses',
      send: async () => {
        time.advance(5 * MINUTE);
        const [overtaken] = await outbox.claimDue({ now: time.now(), limit: 10, claimUntil: new Date(time.now().getTime() + 5 * MINUTE), firstTemplateKeys: [] });
        await outbox.markSent(overtaken, { providerMessageId: 'ses-other', sentAt: time.now(), clearContent: false });
        throw new MailDeliveryError('SES email submission failed', 'ses', new Error('Connection reset'));
      },
    };

    await sender({ outbox, transport, time, logger }).drain();

    expect(outbox.rows[0]).toMatchObject({ status: 'SENT', providerMessageId: 'ses-other', attempts: 2, nextAttemptAt: undefined });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.claimLost' }), expect.any(String));
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.retry' }), expect.any(String));
  });

  it('logs the lost claim rather than "sent" when another sender took the email over while this one sent it', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const logger = fakeLogger();
    const transport: MailDeliveryProvider = {
      providerName: 'ses',
      send: async () => {
        time.advance(5 * MINUTE);
        await outbox.claimDue({ now: time.now(), limit: 10, claimUntil: new Date(time.now().getTime() + 5 * MINUTE), firstTemplateKeys: [] });
        return { provider: 'ses', messageId: 'ses-slow' };
      },
    };

    await sender({ outbox, transport, time, logger }).drain();

    expect(outbox.rows[0]).toMatchObject({ status: 'SENDING', attempts: 2 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.claimLost' }), expect.any(String));
    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.sent' }), expect.any(String));
  });

  describe('a transport send that hangs', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    it('is cut off after a minute, well inside its 5-minute claim, aborting the transport\'s request and putting the email back for a retry under its own claim', async () => {
      const time = clock();
      const outbox = inMemoryEmailMessages(time.now);
      await outbox.record(queued(1));
      const logger = fakeLogger();
      const signals: AbortSignal[] = [];
      // A send that never answers on its own: only the cut-off ends it.
      const transport: MailDeliveryProvider = {
        providerName: 'ses',
        send: (_message, signal) => {
          signals.push(signal);
          return new Promise(() => undefined);
        },
      };

      const draining = sender({ outbox, transport, time, logger }).drain();
      await jest.advanceTimersByTimeAsync(MINUTE);
      await draining;

      expect(signals.map((signal) => signal.aborted)).toEqual([true]);
      expect(outbox.rows[0]).toMatchObject({ status: 'QUEUED', attempts: 1, nextAttemptAt: new Date(START + MINUTE) });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.retry' }), expect.any(String));
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'email.sender.claimLost' }), expect.any(String));
    });
  });

  it('gives up on an email whose claims keep lapsing rather than sending it again and again', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    for (let claim = 0; claim < 4; claim++) {
      await outbox.claimDue({ now: time.now(), limit: 10, claimUntil: time.now(), firstTemplateKeys: [] });
    }
    const { transport, sent } = recordingTransport();

    await sender({ outbox, transport, time }).drain();

    expect(sent).toHaveLength(0);
    expect(outbox.rows[0]).toMatchObject({ status: 'FAILED', attempts: 5 });
  });

  it('looks again before it stops when woken mid-drain, so an email queued meanwhile is sent now', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const sent: string[] = [];
    const transport: MailDeliveryProvider = {
      providerName: 'smtp',
      send: async (message) => {
        sent.push(message.to);
        if (sent.length === 1) {
          // Another request queues an email while this one is being sent.
          await outbox.record(queued(2));
          emailSender.wake();
        }
        return { provider: 'smtp' };
      },
    };
    const emailSender = sender({ outbox, transport, time });

    await emailSender.drain();

    expect(sent).toEqual(['member1@gmail.com', 'member2@gmail.com']);
  });

  it('clears the content of emails that turned 7 days old in the last week, and leaves older emails to the sweeps that already cleared them', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    // Due long after the test, so the drain sends neither and only the sweep touches them.
    const later = { dueAt: new Date(START + 365 * DAY) };
    await outbox.record(queued(1, later));
    time.advance(8 * DAY);
    await outbox.record(queued(2, later));
    time.advance(8 * DAY);
    const { transport } = recordingTransport();

    await sender({ outbox, transport, time }).drain();

    // The first is 16 days old, past the sweep's 7-to-14-day window; the second is 8 days old.
    expect(outbox.rows.map((row) => row.subject)).toEqual(['Welcome to Office League', undefined]);
  });

  it('sends an email queued while the drain is clearing old content, rather than leaving it for the next tick', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    const clearContent = outbox.clearContentCreatedBetween.bind(outbox);
    outbox.clearContentCreatedBetween = async (from, before) => {
      // Another request queues an email while the drain sweeps old content.
      await outbox.record(queued(2));
      emailSender.wake();
      return clearContent(from, before);
    };
    const { transport, sent } = recordingTransport();
    const emailSender = sender({ outbox, transport, time });

    await emailSender.drain();

    expect(sent.map((message) => message.to)).toEqual(['member1@gmail.com', 'member2@gmail.com']);
  });

  it('still sends due email when clearing old content fails, logging the failed sweep', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record(queued(1));
    outbox.clearContentCreatedBetween = () => Promise.reject(new Error('sweep timed out'));
    const { transport, sent } = recordingTransport();
    const logger = fakeLogger();

    await sender({ outbox, transport, time, logger }).drain();

    expect(sent.map((message) => message.to)).toEqual(['member1@gmail.com']);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.sender.sweepFailure' }),
      expect.any(String),
    );
  });

  it('logs a failed pass and resolves, so the next tick tries again', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    outbox.claimDue = () => Promise.reject(new Error('database unavailable'));
    const logger = fakeLogger();

    await expect(sender({ outbox, transport: recordingTransport().transport, time, logger }).drain()).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.sender.failure' }),
      expect.any(String),
    );
  });

  it('clears the subject and bodies of emails older than 7 days, at most once an hour, keeping the rows', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    await outbox.record({ ...queued(1), status: 'SKIPPED', skipReason: 'EMAIL_DISABLED' });
    await outbox.record(queued(2));
    const { transport } = recordingTransport();
    const emailSender = sender({ outbox, transport, time });
    await emailSender.drain();

    time.advance(7 * 24 * 60 * MINUTE + 1);
    await outbox.record(queued(3, { dueAt: new Date(time.now().getTime() + MINUTE) }));
    await emailSender.drain();

    expect(outbox.rows.map((row) => [row.status, row.subject])).toEqual([
      ['SKIPPED', undefined],
      ['SENT', undefined],
      ['QUEUED', 'Welcome to Office League'],
    ]);
  });

  it('looks for due email at the tick it is given, so a worker sends an email an API task queued without being woken', async () => {
    jest.useFakeTimers();
    try {
      const time = clock();
      const outbox = inMemoryEmailMessages(time.now);
      const { transport, sent } = recordingTransport();
      const worker = new EmailSender({ emailTemplateDefinitions,
        delivery: outbox,
        messages: outbox,
        transport,
        readConfig: () => EMAIL_SETTINGS.defaults('prod'),
        logger: fakeLogger(),
        now: time.now,
        sleep: time.sleep,
        tuning: { ...TEST_EMAIL_TUNING.sender, tickMs: 1000 },
      });
      worker.start();
      await jest.advanceTimersByTimeAsync(0);
      // Queued by another task, so nothing wakes this sender: only its timer finds the email.
      await outbox.record(queued(1));

      await jest.advanceTimersByTimeAsync(1000);
      await worker.stop();

      expect(sent.map((message) => message.to)).toEqual(['member1@gmail.com']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('told to stop mid-send, marks the emails it is sending and claims no more, so the next task never sends one twice', async () => {
    const time = clock();
    const outbox = inMemoryEmailMessages(time.now);
    const { transport, sent } = recordingTransport();
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const slow: typeof transport = {
      ...transport,
      send: async (...email) => {
        const receipt = await transport.send(...email);
        await answered;
        return receipt;
      },
    };
    const settings = { ...EMAIL_SETTINGS.defaults('prod'), sendRatePerSecond: 1 };
    const worker = new EmailSender({ emailTemplateDefinitions,
      delivery: outbox,
      messages: outbox,
      transport: slow,
      readConfig: () => settings,
      logger: fakeLogger(),
      now: time.now,
      sleep: time.sleep,
      tuning: TEST_EMAIL_TUNING.sender,
    });
    await outbox.record(queued(1));
    await outbox.record(queued(2));
    void worker.drain();
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(sent).toHaveLength(1);

    const stopped = worker.stop();
    answer();
    await stopped;
    await worker.drain();

    expect(sent).toHaveLength(1);
    expect(outbox.rows.map((row) => row.status).sort()).toEqual([EmailMessageStatus.QUEUED, EmailMessageStatus.SENT]);
  });
});

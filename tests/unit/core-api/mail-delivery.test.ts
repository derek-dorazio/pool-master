import { Credential } from '../../../packages/core-api/src/core/config';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { EmailConfigSchema } from '@poolmaster/shared/dto';
import {
  EMAIL_SETTINGS,
  MailDeliveryConfigError,
  MailDeliveryError,
  MailDeliveryThrottledError,
  SesMailDeliveryProvider,
  SmtpMailDeliveryProvider,
  createMailDeliveryProvider,
  formatMailAddress,
  readApplicationBaseUrl,
  readMailDeliveryConfig,
  readSesEventsTopicArn,
} from '../../../packages/core-api/src/modules/email';
import { fakeLogger } from '../../support/fake-logger';
import { insideUnitOfWork } from '../../support/unit-of-work';
import nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type Mail from 'nodemailer/lib/mailer';
import { TEST_TUNING } from '../../support/system-config';

const SEND_LIMIT_MS = TEST_TUNING.timeout.mailSendMs;

/** A send the sender never cuts off. */
const NOT_CUT_OFF = new AbortController().signal;

describe('pool-master-7ij mail delivery provider configuration', () => {
  it('selects SMTP for local Mailpit-friendly delivery', () => {
    const config = readMailDeliveryConfig(SEND_LIMIT_MS, {
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'mailpit',
      SMTP_PORT: '1025',
      SMTP_FROM: 'noreply@poolmaster.local',
    }, null);

    expect(config).toEqual({
      provider: 'smtp',
      fromEmail: 'noreply@poolmaster.local', sendLimitMs: SEND_LIMIT_MS,
      smtp: {
        host: 'mailpit',
        port: 1025,
        secure: false,
        login: null,
      },
    });
  });

  it('selects SES for deployed delivery with AWS endpoint overrides when present', () => {
    const config = readMailDeliveryConfig(SEND_LIMIT_MS, {
      EMAIL_PROVIDER: 'ses',
      AWS_REGION: 'us-east-2',
      AWS_ENDPOINT: 'http://localhost:4566',
      SES_FROM_EMAIL: 'noreply@example.com',
      SES_CONFIGURATION_SET: 'poolmaster-qa',
    }, null);

    expect(config).toEqual({
      provider: 'ses',
      fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS,
      ses: {
        region: 'us-east-2',
        endpoint: 'http://localhost:4566',
        configurationSetName: 'poolmaster-qa',
      },
    });
  });

  it('refuses EMAIL_PROVIDER=disabled, which EMAIL_CONFIG replaced', () => {
    expect(() => readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'disabled' }, null)).toThrow(MailDeliveryConfigError);
  });

  it('rejects unsupported providers', () => {
    expect(() => readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'unsupported-provider' }, null)).toThrow(
      MailDeliveryConfigError,
    );
  });

  it('normalizes the application base URL for invite links', () => {
    expect(readApplicationBaseUrl({ APP_BASE_URL: 'https://qa.example.com///' })).toBe(
      'https://qa.example.com',
    );
  });
});

describe('pool-master-7ij SES mail delivery provider', () => {
  it('submits one email to SES v2 from the given sender, through the configuration set, without logging message content', async () => {
    const sentCommands: SendEmailCommand[] = [];
    const client = {
      send: jest.fn(async (command: SendEmailCommand) => {
        sentCommands.push(command);
        return { MessageId: 'ses-message-1', $metadata: {} };
      }),
    };
    const logger = fakeLogger();
    const provider = new SesMailDeliveryProvider(
      {
        provider: 'ses',
        fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS,
        ses: {
          region: 'us-east-2',
          configurationSetName: 'poolmaster-qa',
        },
      },
      client,
      logger,
    );

    const result = await provider.send({
      from: { name: 'Office League', address: 'officeleague@qa.example.com' },
      to: 'member@example.com',
      subject: 'League invitation',
      text: 'Plain text body',
      html: '<p>HTML body</p>',
      metadata: {
        templateKey: 'LEAGUE_MEMBER_INVITE',
        leagueId: 'league-1',
        invitationId: 'invite-1',
      },
    }, NOT_CUT_OFF);

    expect(result).toEqual({ provider: 'ses', messageId: 'ses-message-1' });
    expect(sentCommands).toHaveLength(1);
    expect(sentCommands[0].input).toEqual({
      FromEmailAddress: '"Office League" <officeleague@qa.example.com>',
      Destination: { ToAddresses: ['member@example.com'] },
      ConfigurationSetName: 'poolmaster-qa',
      Content: {
        Simple: {
          Subject: { Data: 'League invitation', Charset: 'UTF-8' },
          Body: {
            Text: { Data: 'Plain text body', Charset: 'UTF-8' },
            Html: { Data: '<p>HTML body</p>', Charset: 'UTF-8' },
          },
        },
      },
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('Plain text body');
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('HTML body');
  });

  it.each([
    ['TooManyRequestsException', MailDeliveryThrottledError],
    ['MessageRejected', MailDeliveryError],
  ])('reports an SES %s as %p, so only sending too fast is retried without counting the try', async (name, expected) => {
    const refusal = Object.assign(new Error('SES refused'), { name });
    const provider = new SesMailDeliveryProvider(
      { provider: 'ses', fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS, ses: { region: 'us-east-2' } },
      { send: () => Promise.reject(refusal) },
    );

    const attempt = provider.send({
      from: { name: 'Office League', address: 'officeleague@qa.example.com' },
      to: 'member@gmail.com',
      subject: 'League invitation',
      text: 'Plain text body',
      html: '<p>HTML body</p>',
      metadata: { templateKey: 'LEAGUE_MEMBER_INVITE' },
    }, NOT_CUT_OFF);

    await expect(attempt).rejects.toBeInstanceOf(expected);
    await expect(attempt).rejects.toMatchObject({ cause: refusal });
    if (expected === MailDeliveryError) {
      await expect(attempt).rejects.not.toBeInstanceOf(MailDeliveryThrottledError);
    }
  });
});

describe('the SES client\'s abort', () => {
  it('hands SES the sender\'s abort signal, so a send the sender cuts off stops its request', async () => {
    const signals: AbortSignal[] = [];
    const provider = new SesMailDeliveryProvider(
      { provider: 'ses', fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS, ses: { region: 'us-east-2' } },
      { send: (_command, options) => { signals.push(options.abortSignal); return Promise.resolve({ MessageId: 'ses-1', $metadata: {} }); } },
    );
    const cutOff = new AbortController();

    await provider.send({
      from: { name: 'Office League', address: 'officeleague@qa.example.com' },
      to: 'member@gmail.com',
      subject: 'League invitation',
      text: 'Plain text body',
      html: '<p>HTML body</p>',
      metadata: { templateKey: 'LEAGUE_MEMBER_INVITE' },
    }, cutOff.signal);

    expect(signals).toEqual([cutOff.signal]);
  });
});

describe('the From header', () => {
  it('quotes a plain display name, escaping its quotes and backslashes', () => {
    expect(formatMailAddress({ name: 'The "A" Team \\ Co', address: 'ateam@qa.example.com' }))
      .toBe('"The \\"A\\" Team \\\\ Co" <ateam@qa.example.com>');
  });

  it('encodes a display name that is not plain ASCII as UTF-8 words of at most 75 characters each', () => {
    const name = 'Liga de Fútbol Ñandú de la Oficina Central';
    const header = formatMailAddress({ name, address: 'liga@qa.example.com' });
    const words = header.replace(' <liga@qa.example.com>', '').split(' ');

    expect(words.every((word) => /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(word) && word.length <= 75)).toBe(true);
    expect(words.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join('')).toBe(name);
  });
});

describe('EMAIL_CONFIG defaults', () => {
  it('sends nothing on QA until a root admin turns email on', () => {
    expect(EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'qa' }).enabled).toBe(false);
  });

  it('sends every email to everyone everywhere else', () => {
    expect(EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' })).toEqual({
      enabled: true,
      allowedRecipients: [],
      sendRatePerSecond: 10,
      entryReminderHours: [48, 24, 3],
      manualEntryReminderWaitHours: 24,
      standingsBufferMinutes: 30,
      rescheduleNoticeGapHours: 24,
      weeklyDigestHour: 3,
      templates: {
        LEAGUE_MEMBER_INVITE: true,
        LEAGUE_JOIN_SUCCESS: true,
        CONTEST_ENTRY_COMPLETED: true,
        CONTEST_STARTED_SUMMARY: true,
        CONTEST_ENTRY_REMINDER: true,
        CONTEST_OPENED: true,
        CONTEST_STANDINGS: true,
        CONTEST_RESULTS: true,
        CONTEST_EVENT_CHANGED: true,
        CONTEST_RESULTS_CORRECTED: true,
        EVENT_COMING_UP: true,
        EVENT_READY_FOR_CONTESTS: true,
        EVENT_WEEKLY_DIGEST: true,
        LEAGUE_MEMBER_JOINED: true,
        CONTEST_EXPANDED: true,
        LEAGUE_PLAN_PREVIEW_ENDING: true,
        CONTEST_NOT_OPEN: true,
        EVENT_STILL_DRAFT: true,
        SLOT_RESETTLED_AUTOMATICALLY: true,
        SQUAD_OWNER_INVITE: true,
        SQUAD_OWNER_ADDED: true,
        YEAR_IN_REVIEW: true,
      },
    });
  });

  it('refuses to pick a default when POOLMASTER_ENVIRONMENT is unset, instead of guessing email should be on', () => {
    expect(() => EMAIL_SETTINGS.defaults({ ENVIRONMENT: 'qa' })).toThrow(/POOLMASTER_ENVIRONMENT/);
  });
});

describe('EMAIL_CONFIG send rate', () => {
  it('takes a whole number of emails a second from 1 to 100', () => {
    const base = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'qa' });
    const parses = (sendRatePerSecond: number) => EmailConfigSchema.safeParse({ ...base, sendRatePerSecond }).success;

    expect([1, 14, 100].map(parses)).toEqual([true, true, true]);
    expect([0, 101, 2.5].map(parses)).toEqual([false, false, false]);
  });
});

describe('EMAIL_CONFIG entry reminder hours', () => {
  it('takes one to five whole numbers of hours from 1 to 168 (a week)', () => {
    const base = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'qa' });
    const parses = (entryReminderHours: number[]) => EmailConfigSchema.safeParse({ ...base, entryReminderHours }).success;

    expect([[3], [168, 48, 24, 3, 1]].map(parses)).toEqual([true, true]);
    expect([[], [48, 24, 12, 6, 3, 1], [0], [169], [2.5]].map(parses)).toEqual([false, false, false, false, false]);
  });
});

describe('EMAIL_CONFIG allowed recipients', () => {
  it('stores addresses and @domains lowercased and trimmed, and refuses anything else', () => {
    const base = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'qa' });

    expect(EmailConfigSchema.parse({ ...base, allowedRecipients: [' Derek@Gmail.com ', '@Simulator.AmazonSES.com'] }).allowedRecipients)
      .toEqual(['derek@gmail.com', '@simulator.amazonses.com']);
    for (const invalid of ['gmail.com', 'derek@', '@', 'two words@gmail.com', '@nodot']) {
      expect(EmailConfigSchema.safeParse({ ...base, allowedRecipients: [invalid] }).success).toBe(false);
    }
  });
});

describe('one-click unsubscribe headers', () => {
  function sesProvider(sentCommands: SendEmailCommand[]) {
    return new SesMailDeliveryProvider(
      { provider: 'ses', fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS, ses: { region: 'us-east-2' } },
      {
        send: (command: SendEmailCommand) => {
          sentCommands.push(command);
          return Promise.resolve({ MessageId: 'ses-message-1', $metadata: {} });
        },
      },
    );
  }

  it('sends List-Unsubscribe and List-Unsubscribe-Post through SES on an email that carries an unsubscribe URL, so mail apps show a one-click Unsubscribe', async () => {
    const sentCommands: SendEmailCommand[] = [];

    await sesProvider(sentCommands).send({
      from: { name: 'Office League', address: 'officeleague@qa.example.com' },
      to: 'member@gmail.com',
      subject: 'Entry submitted',
      text: 'Plain text body',
      html: '<p>HTML body</p>',
      listUnsubscribeUrl: 'https://qa.example.com/api/v1/email/unsubscribe?token=abc',
      metadata: { templateKey: 'CONTEST_ENTRY_COMPLETED' },
    }, NOT_CUT_OFF);

    expect(sentCommands[0].input.Content?.Simple?.Headers).toEqual([
      { Name: 'List-Unsubscribe', Value: '<https://qa.example.com/api/v1/email/unsubscribe?token=abc>' },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ]);
  });

  it('sends no extra headers through SES on an email a member cannot turn off', async () => {
    const sentCommands: SendEmailCommand[] = [];

    await sesProvider(sentCommands).send({
      from: { name: 'Office League', address: 'officeleague@qa.example.com' },
      to: 'member@gmail.com',
      subject: 'League invitation',
      text: 'Plain text body',
      html: '<p>HTML body</p>',
      metadata: { templateKey: 'LEAGUE_MEMBER_INVITE' },
    }, NOT_CUT_OFF);

    expect(sentCommands[0].input.Content?.Simple).not.toHaveProperty('Headers');
  });
});

describe('SMTP mail delivery provider', () => {
  const smtp = { provider: 'smtp' as const, fromEmail: 'noreply@poolmaster.local', sendLimitMs: SEND_LIMIT_MS, smtp: { host: 'mailpit', port: 1025, secure: false, login: null } };
  const message = {
    from: { name: 'Office League', address: 'officeleague@qa.example.com' },
    to: 'member@example.com',
    subject: 'League invitation',
    text: 'Plain text body',
    html: '<p>HTML body</p>',
    listUnsubscribeUrl: 'https://app.example.test/unsubscribe/abc',
    metadata: { templateKey: 'LEAGUE_MEMBER_INVITE' as const, contestId: 'contest-1', entryId: 'entry-1' },
  };

  /**
   * A real SMTP transport that never connects: its sendMail answers as the test says. sendMail is
   * overloaded (callback and promise forms), so a spy on it types its answer as the callback
   * form's `void`; the promise form the provider calls is set in its place instead.
   */
  function smtpTransport(answer: (mail: Mail.Options) => Promise<SMTPTransport.SentMessageInfo>) {
    const transport = nodemailer.createTransport({ host: 'mailpit', port: 1025, secure: false });
    const sendMail = jest.fn(answer);
    transport.sendMail = sendMail;
    return { transport, sendMail };
  }

  /** What the SMTP server answers for an email it took. */
  function sentInfo(messageId: string): SMTPTransport.SentMessageInfo {
    return { envelope: { from: 'officeleague@qa.example.com', to: ['member@example.com'] }, messageId, accepted: ['member@example.com'], rejected: [], pending: [], response: '250 OK', envelopeTime: 4, messageTime: 12, messageSize: 2048 };
  }

  it('submits one email with its one-click unsubscribe headers, and answers with the server\'s message id', async () => {
    const { transport, sendMail } = smtpTransport(async () => sentInfo('<smtp-1@mailpit>'));
    const logger = fakeLogger();
    const provider = new SmtpMailDeliveryProvider(smtp, transport, logger);

    await expect(provider.send(message)).resolves.toEqual({ provider: 'smtp', messageId: '<smtp-1@mailpit>' });

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['member@example.com'],
      headers: { 'List-Unsubscribe': '<https://app.example.test/unsubscribe/abc>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }));
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'mailDelivery.smtp.send.success', data: { toCount: 1, templateKey: 'LEAGUE_MEMBER_INVITE', leagueId: null, contestId: 'contest-1', entryId: 'entry-1', invitationId: null, messageId: '<smtp-1@mailpit>' } },
      expect.any(String),
    );
  });

  it('refuses an SMTP send inside a unit of work before the transport is touched (#3005)', async () => {
    const { transport, sendMail } = smtpTransport(async () => sentInfo('<smtp-1@mailpit>'));
    const provider = new SmtpMailDeliveryProvider(smtp, transport);

    await expect(insideUnitOfWork(() => provider.send(message))).rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', message: expect.stringContaining('(smtp.sendMail)') as unknown });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('refuses an SES send inside a unit of work before the client is touched (#3005)', async () => {
    const send = jest.fn(() => Promise.resolve({ MessageId: 'ses-message-1', $metadata: {} }));
    const provider = new SesMailDeliveryProvider({ provider: 'ses', fromEmail: 'noreply@example.com', sendLimitMs: SEND_LIMIT_MS, ses: { region: 'us-east-2' } }, { send });

    await expect(insideUnitOfWork(() => provider.send(message, NOT_CUT_OFF))).rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', message: expect.stringContaining('(ses.sendEmail)') as unknown });
    expect(send).not.toHaveBeenCalled();
  });

  it('answers no message id when the server gives none, and no headers on an email a member cannot turn off', async () => {
    // A server answer with no message id: the field is taken off, as some servers leave it out.
    const info = sentInfo('');
    Reflect.deleteProperty(info, 'messageId');
    const { transport, sendMail } = smtpTransport(async () => info);
    const provider = new SmtpMailDeliveryProvider(smtp, transport);

    await expect(provider.send({ ...message, listUnsubscribeUrl: undefined })).resolves.toEqual({ provider: 'smtp', messageId: undefined });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ headers: {} }));
  });

  it('reports a failed submission as a MailDeliveryError carrying its cause', async () => {
    const refusal = new Error('connection refused');
    const { transport } = smtpTransport(async () => {
      throw refusal;
    });
    const provider = new SmtpMailDeliveryProvider(smtp, transport, fakeLogger());

    await expect(provider.send(message)).rejects.toMatchObject({ cause: refusal });
    await expect(provider.send(message)).rejects.toBeInstanceOf(MailDeliveryError);
  });

  it('builds its own SES client with one attempt and connection and request limits inside the send limit, so a timed-out send is never retried inside one try', async () => {
    // The AWS SDK finds its own sign-in, and looks for it before it reaches its request handler.
    const environment = jest.replaceProperty(process, 'env', { ...process.env, AWS_ACCESS_KEY_ID: 'key', AWS_SECRET_ACCESS_KEY: 'secret' });
    const provider = new SesMailDeliveryProvider(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'ses' }, null));
    const client = provider['client'];
    if (!(client instanceof SESv2Client)) throw new Error('expected the provider to build its own SES client');

    expect(await client.config.maxAttempts()).toBe(1);
    // The request handler resolves its options on its first request: one cut off before it is sent.
    await expect(client.send(new SendEmailCommand({ Content: {} }), { abortSignal: AbortSignal.abort() })).rejects.toThrow();
    environment.restore();
    const handler = client.config.requestHandler;
    if (!(handler instanceof NodeHttpHandler)) throw new Error('expected the SES client to use the Node request handler');
    const limits = handler.httpHandlerConfigs();
    expect(limits.connectionTimeout).toBeGreaterThan(0);
    expect(limits.connectionTimeout).toBeLessThan(SEND_LIMIT_MS);
    expect(limits.requestTimeout).toBeGreaterThan(0);
    expect(limits.requestTimeout).toBeLessThan(SEND_LIMIT_MS);
  });

  it('builds its own SMTP transport with connection, greeting and socket limits inside the send limit, since nodemailer takes no abort signal', () => {
    const provider = new SmtpMailDeliveryProvider(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'smtp' }, null));
    const options = provider['transport'].options as SMTPTransport.Options;

    for (const limit of [options.connectionTimeout, options.greetingTimeout, options.socketTimeout]) {
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThan(SEND_LIMIT_MS);
    }
  });

  it('refuses a provider built without its own settings', () => {
    expect(() => new SmtpMailDeliveryProvider({ provider: 'smtp', fromEmail: 'noreply@poolmaster.local', sendLimitMs: SEND_LIMIT_MS })).toThrow(MailDeliveryConfigError);
    expect(() => new SesMailDeliveryProvider({ provider: 'ses', fromEmail: 'noreply@poolmaster.local', sendLimitMs: SEND_LIMIT_MS })).toThrow(MailDeliveryConfigError);
  });
});

describe('mail delivery provider from the environment', () => {
  it('builds the provider the environment names', () => {
    expect(createMailDeliveryProvider(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'smtp' }, null)).providerName).toBe('smtp');
    expect(createMailDeliveryProvider(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'ses' }, null)).providerName).toBe('ses');
  });

  it('signs in to the mail server with the login it is given, and sends with no sign-in when it has none', () => {
    const login = { username: new Credential('user'), password: new Credential('secret') };
    const authOf = (given: typeof login | null) => (new SmtpMailDeliveryProvider(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'smtp' }, given))['transport'].options as SMTPTransport.Options).auth;

    expect(authOf(login)).toEqual({ user: 'user', pass: 'secret' });
    expect(authOf(null)).toBeUndefined();
  });

  it('defaults to SMTP on localhost:1025, takes the other provider\'s sender when its own is unset, and refuses a port that is not a positive number', () => {
    expect(readMailDeliveryConfig(SEND_LIMIT_MS, {}, null)).toMatchObject({ provider: 'smtp', fromEmail: 'noreply@poolmaster.local', sendLimitMs: SEND_LIMIT_MS, smtp: { host: 'localhost', port: 1025, secure: false } });
    expect(readMailDeliveryConfig(SEND_LIMIT_MS, { SES_FROM_EMAIL: 'ses@example.com', SMTP_SECURE: ' TRUE ' }, null)).toMatchObject({ fromEmail: 'ses@example.com', sendLimitMs: SEND_LIMIT_MS, smtp: { secure: true } });
    expect(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'SES', SMTP_FROM: 'smtp@example.com' }, null)).toMatchObject({ provider: 'ses', fromEmail: 'smtp@example.com', sendLimitMs: SEND_LIMIT_MS, ses: { region: 'us-east-1' } });
    expect(readMailDeliveryConfig(SEND_LIMIT_MS, { EMAIL_PROVIDER: 'ses' }, null).fromEmail).toBe('noreply@poolmaster.local');
    expect(() => readMailDeliveryConfig(SEND_LIMIT_MS, { SMTP_PORT: 'zero' }, null)).toThrow('Invalid SMTP_PORT: zero');
    expect(() => readMailDeliveryConfig(SEND_LIMIT_MS, { SMTP_PORT: '-25' }, null)).toThrow('Invalid SMTP_PORT: -25');
  });

  it('serves links from the local web app when no base URL is set', () => {
    expect(readApplicationBaseUrl({})).toBe('http://localhost:5173');
  });

  it('accepts SES delivery events from the trimmed topic set, and from no topic when it is unset or blank', () => {
    expect(readSesEventsTopicArn({ SES_EVENTS_TOPIC_ARN: ' arn:aws:sns:us-east-1:123456789012:ses-events ' })).toBe('arn:aws:sns:us-east-1:123456789012:ses-events');
    expect(readSesEventsTopicArn({ SES_EVENTS_TOPIC_ARN: '   ' })).toBeUndefined();
    expect(readSesEventsTopicArn({})).toBeUndefined();
  });
});

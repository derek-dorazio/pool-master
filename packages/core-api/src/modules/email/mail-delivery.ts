import {
  SESv2Client,
  SendEmailCommand,
  type SESv2ClientConfig,
  type SendEmailCommandOutput,
} from '@aws-sdk/client-sesv2';
import { createTransport, type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { FastifyBaseLogger } from 'fastify';
import type { SystemEmailTemplateKey } from './system-email-templates';
import { errorMessage } from '../../core/error-message';
import { leavingTheProcess } from '../../core/outbound';

export type MailDeliveryProviderName = 'smtp' | 'ses';

/** A sender: a display name and an address at the environment's sending domain. */
export interface MailAddress {
  name: string;
  address: string;
}

/** One rendered email to one person. There is no Reply-To: replies to the sender bounce. */
export interface MailDeliveryMessage {
  from: MailAddress;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The one-click unsubscribe URL, on an email a member can turn off: sent as List-Unsubscribe. */
  listUnsubscribeUrl?: string;
  metadata: {
    templateKey: SystemEmailTemplateKey;
    leagueId?: string;
    contestId?: string;
    entryId?: string;
    invitationId?: string;
  };
}

export interface MailDeliveryResult {
  provider: MailDeliveryProviderName;
  messageId?: string;
}

/**
 * How long one transport send may take, every retry of the transport's own included (#3052). The
 * sender cuts a send off here and aborts it through `signal`, and it is well inside the sender's
 * claim on the email (`EMAIL_CLAIM_MS`), so a hung send never outlives its claim and overlaps the
 * next sender's try of the same email.
 */
export const TRANSPORT_SEND_LIMIT_MS = 60_000;

/**
 * The transports' own time limits, from the send limit (#3052; the AWS SDK and nodemailer set none
 * that short by default). A connection that does not open in a twelfth of it, or a request quiet
 * for three quarters of it, fails the try, which the sender's retry tries again later. Only a
 * near-hung call is cut off.
 */
const TRANSPORT_CONNECTION_TIMEOUT_MS = TRANSPORT_SEND_LIMIT_MS / 12;
const TRANSPORT_IDLE_TIMEOUT_MS = (TRANSPORT_SEND_LIMIT_MS * 3) / 4;

export interface MailDeliveryProvider {
  readonly providerName: MailDeliveryProviderName;
  /**
   * Sends one email; `signal` aborts the send once the sender has cut it off. SES stops its
   * request on it; SMTP has no abort, so its send is bounded by its socket time limits instead.
   */
  send(message: MailDeliveryMessage, signal: AbortSignal): Promise<MailDeliveryResult>;
}

export interface MailDeliveryConfig {
  provider: MailDeliveryProviderName;
  /** The environment's `noreply@` address; its domain is the sending domain. */
  fromEmail: string;
  smtp?: SmtpMailDeliveryConfig;
  ses?: SesMailDeliveryConfig;
}

export interface SmtpMailDeliveryConfig {
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
}

export interface SesMailDeliveryConfig {
  region: string;
  endpoint?: string;
  configurationSetName?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface SesClientLike {
  send(command: SendEmailCommand, options: { abortSignal: AbortSignal }): Promise<SendEmailCommandOutput>;
}

/**
 * The SES client's settings: the account's region and keys, with the time limits above, and one
 * attempt. The SDK would retry its own timeout as transient, sending an email SES had accepted a
 * second time inside one try; SESv2 SendEmail has no idempotency key, so the sender's retry, after
 * a cut-off, is the only one (#3052).
 */
function sesClientConfig(ses: SesMailDeliveryConfig): SESv2ClientConfig {
  return {
    region: ses.region,
    endpoint: ses.endpoint,
    credentials: ses.accessKeyId && ses.secretAccessKey
      ? { accessKeyId: ses.accessKeyId, secretAccessKey: ses.secretAccessKey }
      : undefined,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: TRANSPORT_CONNECTION_TIMEOUT_MS, requestTimeout: TRANSPORT_IDLE_TIMEOUT_MS },
  };
}

export class MailDeliveryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailDeliveryConfigError';
  }
}

export class MailDeliveryError extends Error {
  constructor(
    message: string,
    readonly provider: MailDeliveryProviderName,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

/** The transport refused the email for now because it is sending too fast; the try doesn't count. */
export class MailDeliveryThrottledError extends MailDeliveryError {
  constructor(provider: MailDeliveryProviderName, cause?: unknown) {
    super('Email submission was throttled', provider, cause);
    this.name = 'MailDeliveryThrottledError';
  }
}

/**
 * The From header value. A display name that is not plain ASCII is RFC 2047 encoded, since SES
 * takes the header as given, in words of ten characters so none passes the 75-character limit;
 * a quoted ASCII name escapes its quotes and backslashes.
 */
export function formatMailAddress(from: MailAddress): string {
  if (/^[\x20-\x7e]*$/.test(from.name)) {
    return `"${from.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" <${from.address}>`;
  }
  const characters = Array.from(from.name);
  const words: string[] = [];
  for (let start = 0; start < characters.length; start += ENCODED_WORD_CHARACTERS) {
    const chunk = characters.slice(start, start + ENCODED_WORD_CHARACTERS).join('');
    words.push(`=?UTF-8?B?${Buffer.from(chunk, 'utf8').toString('base64')}?=`);
  }
  return `${words.join(' ')} <${from.address}>`;
}

/** At most 4 UTF-8 bytes each: 40 bytes is 56 base64 characters, plus 12 for the markers. */
const ENCODED_WORD_CHARACTERS = 10;

export class SmtpMailDeliveryProvider implements MailDeliveryProvider {
  readonly providerName = 'smtp' as const;

  private readonly transport: Transporter<SMTPTransport.SentMessageInfo>;

  constructor(
    config: MailDeliveryConfig,
    transport?: Transporter<SMTPTransport.SentMessageInfo>,
    private readonly logger?: FastifyBaseLogger,
  ) {
    if (!config.smtp) {
      throw new MailDeliveryConfigError('SMTP mail provider requires smtp configuration.');
    }
    this.transport = transport ?? createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.username && config.smtp.password
        ? { user: config.smtp.username, pass: config.smtp.password }
        : undefined,
      // nodemailer takes no abort signal: these keep a send inside the sender's cut-off (#3052).
      connectionTimeout: TRANSPORT_CONNECTION_TIMEOUT_MS,
      greetingTimeout: TRANSPORT_CONNECTION_TIMEOUT_MS,
      socketTimeout: TRANSPORT_IDLE_TIMEOUT_MS,
    });
  }

  /** Leaves the process: refused inside a unit of work (#3005), before the transport is touched. */
  send(message: MailDeliveryMessage): Promise<MailDeliveryResult> {
    return leavingTheProcess('smtp.sendMail', () => this.submit(message));
  }

  private async submit(message: MailDeliveryMessage): Promise<MailDeliveryResult> {
    const recipients = [message.to];
    this.logger?.debug({
      action: 'mailDelivery.smtp.send.enter',
      data: deliveryRefs(message),
    }, 'Submitting SMTP email');
    try {
      const result = await this.transport.sendMail({
        from: message.from,
        to: recipients,
        subject: message.subject,
        text: message.text,
        html: message.html,
        headers: Object.fromEntries(listUnsubscribeHeaders(message).map(({ Name, Value }) => [Name, Value])),
      });
      const messageId = typeof result.messageId === 'string' ? result.messageId : undefined;
      this.logger?.info({
        action: 'mailDelivery.smtp.send.success',
        data: { ...deliveryRefs(message), messageId: messageId ?? null },
      }, 'Submitted SMTP email');
      return { provider: this.providerName, messageId };
    } catch (err) {
      this.logger?.error({
        action: 'mailDelivery.smtp.send.failure',
        data: { ...deliveryRefs(message), error: errorMessage(err) },
      }, 'SMTP email submission failed');
      throw new MailDeliveryError('SMTP email submission failed', this.providerName, err);
    }
  }
}

/** What SES v2 calls a send over the account's sending rate. */
const SES_THROTTLED_ERROR = 'TooManyRequestsException';

export class SesMailDeliveryProvider implements MailDeliveryProvider {
  readonly providerName = 'ses' as const;

  private readonly client: SesClientLike;

  constructor(
    private readonly config: MailDeliveryConfig,
    client?: SesClientLike,
    private readonly logger?: FastifyBaseLogger,
  ) {
    if (!config.ses) {
      throw new MailDeliveryConfigError('SES mail provider requires ses configuration.');
    }
    this.client = client ?? new SESv2Client(sesClientConfig(config.ses));
  }

  /** Leaves the process: refused inside a unit of work (#3005), before the client is touched. */
  send(message: MailDeliveryMessage, signal: AbortSignal): Promise<MailDeliveryResult> {
    return leavingTheProcess('ses.sendEmail', () => this.submit(message, signal));
  }

  private async submit(message: MailDeliveryMessage, signal: AbortSignal): Promise<MailDeliveryResult> {
    const recipients = [message.to];
    const configurationSetName = this.config.ses?.configurationSetName;
    this.logger?.debug({
      action: 'mailDelivery.ses.send.enter',
      data: deliveryRefs(message),
    }, 'Submitting SES email');
    try {
      const command = new SendEmailCommand({
        FromEmailAddress: formatMailAddress(message.from),
        Destination: { ToAddresses: recipients },
        ConfigurationSetName: configurationSetName || undefined,
        Content: {
          Simple: {
            Subject: { Data: message.subject, Charset: 'UTF-8' },
            Body: {
              Text: { Data: message.text, Charset: 'UTF-8' },
              Html: { Data: message.html, Charset: 'UTF-8' },
            },
            // An email a member cannot turn off sends no extra headers.
            ...(message.listUnsubscribeUrl ? { Headers: listUnsubscribeHeaders(message) } : {}),
          },
        },
      });
      const result = await this.client.send(command, { abortSignal: signal });
      this.logger?.info({
        action: 'mailDelivery.ses.send.success',
        data: { ...deliveryRefs(message), messageId: result.MessageId ?? null },
      }, 'Submitted SES email');
      return { provider: this.providerName, messageId: result.MessageId };
    } catch (err) {
      this.logger?.error({
        action: 'mailDelivery.ses.send.failure',
        data: { ...deliveryRefs(message), error: errorMessage(err) },
      }, 'SES email submission failed');
      if (err instanceof Error && err.name === SES_THROTTLED_ERROR) {
        throw new MailDeliveryThrottledError(this.providerName, err);
      }
      throw new MailDeliveryError('SES email submission failed', this.providerName, err);
    }
  }
}

export function readMailDeliveryConfig(
  env: NodeJS.ProcessEnv = process.env,
): MailDeliveryConfig {
  const provider = parseProviderName(env.EMAIL_PROVIDER ?? 'smtp');
  const fromEmail = provider === 'ses'
    ? env.SES_FROM_EMAIL ?? env.SMTP_FROM ?? 'noreply@poolmaster.local'
    : env.SMTP_FROM ?? env.SES_FROM_EMAIL ?? 'noreply@poolmaster.local';

  if (provider === 'smtp') {
    return {
      provider,
      fromEmail,
      smtp: {
        host: env.SMTP_HOST ?? 'localhost',
        port: parsePort(env.SMTP_PORT, 1025),
        secure: parseBoolean(env.SMTP_SECURE),
        username: env.SMTP_USERNAME?.trim() || undefined,
        password: env.SMTP_PASSWORD?.trim() || undefined,
      },
    };
  }

  return {
    provider,
    fromEmail,
    ses: {
      region: env.AWS_REGION ?? 'us-east-1',
      endpoint: env.AWS_ENDPOINT?.trim() || undefined,
      configurationSetName: env.SES_CONFIGURATION_SET?.trim() || undefined,
      accessKeyId: env.AWS_ACCESS_KEY_ID?.trim() || undefined,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY?.trim() || undefined,
    },
  };
}

export function createMailDeliveryProvider(
  config: MailDeliveryConfig = readMailDeliveryConfig(),
  logger?: FastifyBaseLogger,
): MailDeliveryProvider {
  if (config.provider === 'smtp') {
    return new SmtpMailDeliveryProvider(config, undefined, logger);
  }
  return new SesMailDeliveryProvider(config, undefined, logger);
}

export function readApplicationBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.APP_BASE_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

/** The SNS topic SES delivery events arrive on; unset or blank, no topic is accepted. */
export function readSesEventsTopicArn(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.SES_EVENTS_TOPIC_ARN?.trim() || undefined;
}

function parseProviderName(value: string): MailDeliveryProviderName {
  const provider = value.trim().toLowerCase();
  if (provider === 'smtp' || provider === 'ses') return provider;
  throw new MailDeliveryConfigError(`Unsupported EMAIL_PROVIDER: ${value}`);
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new MailDeliveryConfigError(`Invalid SMTP_PORT: ${value}`);
  }
  return parsed;
}

function parseBoolean(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

/**
 * RFC 8058 one-click unsubscribe headers: mail apps show an Unsubscribe button that posts to the
 * URL, and Gmail and Yahoo require them from bulk senders. None on an email that can't be turned off.
 */
function listUnsubscribeHeaders(message: MailDeliveryMessage): { Name: string; Value: string }[] {
  if (!message.listUnsubscribeUrl) return [];
  return [
    { Name: 'List-Unsubscribe', Value: `<${message.listUnsubscribeUrl}>` },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ];
}

/** What a send's log lines say about the email: never its content, only what it was and for whom. */
function deliveryRefs(message: MailDeliveryMessage) {
  return {
    toCount: 1,
    templateKey: message.metadata.templateKey,
    leagueId: message.metadata.leagueId ?? null,
    contestId: message.metadata.contestId ?? null,
    entryId: message.metadata.entryId ?? null,
    invitationId: message.metadata.invitationId ?? null,
  };
}

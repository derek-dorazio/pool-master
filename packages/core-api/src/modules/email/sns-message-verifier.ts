/**
 * Checks that an SNS message really came from AWS (#844 slice 4), before core-api acts on an SES
 * delivery report it carries. SNS signs every message with a certificate it serves from an
 * `sns.<region>.amazonaws.com` URL; the message names that URL, so the URL is checked before the
 * certificate is fetched, and the signature is checked against the certificate.
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 */

import type { Clock } from '../../core/clock';
import { leavingTheProcess } from '../../core/outbound';
import { createVerify } from 'node:crypto';
import type { SnsMessage } from '@poolmaster/shared/dto';

/** The only hosts SNS signs from and confirms subscriptions on. */
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

/** The fields signed for each message type, in the order SNS signs them. */
const SIGNED_FIELDS = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
  UnsubscribeConfirmation: ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'],
} as const satisfies Record<SnsMessage['Type'], readonly (keyof SnsMessage)[]>;

const SIGNATURE_ALGORITHMS = { '1': 'RSA-SHA1', '2': 'RSA-SHA256' } as const;

/** SNS serves its signing certificates under this path, on the topic's own region's host. */
const CERTIFICATE_PATH_PREFIX = '/SimpleNotificationService-';


/** Whether `url` is an https URL on an SNS host, as a signing certificate or subscribe URL must be. */
export function isSnsUrl(url: string, pathSuffix?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:'
    && SNS_HOST.test(parsed.hostname)
    && parsed.port === ''
    && (pathSuffix === undefined || parsed.pathname.endsWith(pathSuffix));
}

export interface SnsMessageVerifierOptions {
  /** Fetches a signing certificate (PEM): `fetchSnsCertificate` in the app. */
  fetchCertificate: (url: string) => Promise<string>;
  now: Clock;
  /** A message older than this is refused. SNS retries a failed delivery within minutes, so anything older is a replay of a captured message. */
  maxAgeMs: number;
  /** How long a failed certificate fetch is remembered: until then its messages are refused with no new fetch. */
  failedFetchKeptMs: number;
}

export class SnsMessageVerifier {
  private readonly certificates = new Map<string, Promise<string>>();
  /** The certificate URLs whose fetch failed, and until when each is not fetched again. */
  private readonly failedUntil = new Map<string, number>();
  private readonly fetchCertificate: (url: string) => Promise<string>;
  private readonly now: Clock;
  private readonly maxAgeMs: number;
  private readonly failedFetchKeptMs: number;

  constructor(options: SnsMessageVerifierOptions) {
    this.fetchCertificate = options.fetchCertificate;
    this.now = options.now;
    this.maxAgeMs = options.maxAgeMs;
    this.failedFetchKeptMs = options.failedFetchKeptMs;
  }

  /**
   * True only for a recent message signed by SNS with a certificate from the SNS host of its
   * topic's region.
   */
  async verify(message: SnsMessage): Promise<boolean> {
    if (!isCertificateUrlFor(message) || !this.isRecent(message.Timestamp)) return false;
    if (this.failedRecently(message.SigningCertURL)) return false;
    // Asked outside the try: a fetch refused inside a unit of work (#3005) is a defect, not a bad signature.
    const fetched = this.certificate(message.SigningCertURL);
    let certificate: string;
    try {
      certificate = await fetched;
    } catch {
      return false;
    }
    const verifier = createVerify(SIGNATURE_ALGORITHMS[message.SignatureVersion]);
    verifier.update(stringToSign(message), 'utf8');
    try {
      return verifier.verify(certificate, message.Signature, 'base64');
    } catch {
      return false;
    }
  }

  private isRecent(timestamp: string): boolean {
    const age = this.now().getTime() - Date.parse(timestamp);
    return age <= this.maxAgeMs;
  }

  /** Whether the URL's fetch failed within the kept time; SNS sends a refused message again, past it. */
  private failedRecently(url: string): boolean {
    const until = this.failedUntil.get(url);
    return until !== undefined && this.now().getTime() < until;
  }

  /** Remembers a failed fetch, and drops the lapsed ones so they do not pile up. */
  private rememberFailure(url: string): void {
    const now = this.now().getTime();
    for (const [failedUrl, until] of this.failedUntil) {
      if (until <= now) this.failedUntil.delete(failedUrl);
    }
    this.failedUntil.set(url, now + this.failedFetchKeptMs);
  }

  /** Certificates rarely change, so each is fetched once; a failed fetch is tried again once its kept time is over (#4620). */
  private certificate(url: string): Promise<string> {
    let pending = this.certificates.get(url);
    if (!pending) {
      // Leaves the process: refused inside a unit of work (#3005), before the fetch starts.
      pending = leavingTheProcess('sns.fetchCertificate', () => this.fetchCertificate(url));
      this.certificates.set(url, pending);
      pending.catch(() => {
        this.certificates.delete(url);
        this.rememberFailure(url);
      });
    }
    return pending;
  }
}

/** The certificate URL must be SNS's own, on the host of the region the message's topic is in. */
function isCertificateUrlFor(message: SnsMessage): boolean {
  if (!isSnsUrl(message.SigningCertURL, '.pem')) return false;
  const { hostname, pathname } = new URL(message.SigningCertURL);
  // arn:aws:sns:<region>:<account>:<topic>
  const topicRegion = message.TopicArn.split(':')[3];
  return hostname === `sns.${topicRegion}.amazonaws.com` && pathname.startsWith(CERTIFICATE_PATH_PREFIX);
}

function stringToSign(message: SnsMessage): string {
  let signed = '';
  for (const field of SIGNED_FIELDS[message.Type]) {
    const value = message[field];
    // Subject is signed only when the message has one.
    if (value !== undefined) signed += `${field}\n${value}\n`;
  }
  return signed;
}

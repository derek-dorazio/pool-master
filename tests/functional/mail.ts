import { z } from 'zod';
import { CapturedMailSchema, type CapturedMail } from '../support/smtp-sink';
import { PrismaEmailMessageStatus, type Prisma } from '@prisma/client';
import { getFunctionalPrisma } from './setup';
import { readFunctionalServerState } from './state';

/**
 * The emails the functional server has sent, read from its SMTP sink (#442). The server is a
 * daemon shared by concurrent runs, so callers filter by a recipient address their own test
 * created rather than counting the whole inbox.
 */
export async function readSentMail(): Promise<CapturedMail[]> {
  const { mailInboxUrl } = readFunctionalServerState();
  if (!mailInboxUrl) {
    throw new Error(
      'The functional server state has no mailInboxUrl: a daemon started by older code is still '
        + 'running. Stop it (coverage/service-functional-api/daemon/server-state.json has its pid) and re-run.',
    );
  }
  const response = await fetch(`${mailInboxUrl}/messages`);
  if (!response.ok) {
    throw new Error(`Mail inbox returned ${response.status}`);
  }
  return z.array(CapturedMailSchema).parse(await response.json());
}

/** Every captured email addressed to `address`, oldest first. */
export async function sentMailTo(address: string): Promise<CapturedMail[]> {
  const wanted = address.toLowerCase();
  return (await readSentMail()).filter((mail) =>
    mail.to.some((recipient) => recipient.toLowerCase() === wanted));
}

/** The captured emails to `address` whose subject is exactly `subject`. */
export async function sentMailWithSubject(address: string, subject: string): Promise<CapturedMail[]> {
  return (await sentMailTo(address)).filter((mail) => mail.subject === subject);
}

/** Every http(s) URL in a plain-text email body, in order. */
export function linksIn(mail: CapturedMail): string[] {
  return mail.text.match(/https?:\/\/[^\s<>"]+/g) ?? [];
}

/** Long enough for a busy CI runner's sender, and short of the 30 s test timeout so a failed wait names what it saw. */
const MAIL_WAIT_MS = 20_000;
const MAIL_POLL_MS = 100;
/** The statuses of an email the sender handed to the sink; the sink keeps it before it answers (smtp-sink). */
const HANDED_TO_SINK: ReadonlySet<PrismaEmailMessageStatus> = new Set([
  PrismaEmailMessageStatus.SENT,
  PrismaEmailMessageStatus.DELIVERED,
  PrismaEmailMessageStatus.BOUNCED,
  PrismaEmailMessageStatus.COMPLAINED,
]);
const IN_FLIGHT: ReadonlySet<PrismaEmailMessageStatus> = new Set([PrismaEmailMessageStatus.QUEUED, PrismaEmailMessageStatus.SENDING]);

/**
 * Waits on the emails' own rows (EmailMessage, the outbox the sender works through) until none
 * matching `where` is queued or sending and at least `handedToSink` of them reached the sink, so a
 * caller then reads the sink or the API once. Answers how many reached the sink. Throws when one
 * failed, waits on a retry after a failed try, or is still short at `deadline` (by default
 * `MAIL_WAIT_MS` from now), naming what it saw (#3365).
 */
export async function awaitEmailMessagesFinal(
  what: string,
  where: Prisma.EmailMessageWhereInput,
  handedToSink = 0,
  deadline = Date.now() + MAIL_WAIT_MS,
): Promise<number> {
  const database = getFunctionalPrisma();
  for (;;) {
    const rows = await database.emailMessage.findMany({ where, select: { status: true, attempts: true, lastError: true } });
    const failed = rows.find((row) => row.status === PrismaEmailMessageStatus.FAILED || (row.status === PrismaEmailMessageStatus.QUEUED && row.attempts > 0));
    if (failed) {
      throw new Error(`${what}: an email ${failed.status === PrismaEmailMessageStatus.FAILED ? 'failed' : 'is waiting on a retry'}: ${failed.lastError ?? 'no error recorded'}`);
    }
    const inFlight = rows.filter((row) => IN_FLIGHT.has(row.status)).length;
    const handed = rows.filter((row) => HANDED_TO_SINK.has(row.status)).length;
    if (inFlight === 0 && handed >= handedToSink) return handed;
    if (Date.now() > deadline) {
      throw new Error(`${what}: ${String(handed)} of ${String(handedToSink)} sent and ${String(inFlight)} still queued or sending after ${String(MAIL_WAIT_MS)} ms`);
    }
    await new Promise((resolve) => { setTimeout(resolve, MAIL_POLL_MS); });
  }
}

/**
 * Reads the sink for mail to `address` once every email queued to it is final, until `enough`
 * finds what the caller waits for; when it does not, waits for one more of the address's outbox
 * rows to be sent before reading again, since what a test waits for may be queued by a job that
 * has not run yet. One deadline covers every pass. Rows are matched by address only: an email that
 * carries a secret has its subject cleared once sent.
 */
async function awaitSinkMail<T>(address: string, what: string, enough: (mail: CapturedMail[]) => T | undefined): Promise<T> {
  const deadline = Date.now() + MAIL_WAIT_MS;
  const where: Prisma.EmailMessageWhereInput = { recipientEmail: { equals: address, mode: 'insensitive' } };
  for (let handedRows = 0; ;) {
    handedRows = await awaitEmailMessagesFinal(what, where, handedRows, deadline);
    const found = enough(await sentMailTo(address));
    if (found !== undefined) return found;
    handedRows += 1;
  }
}

/**
 * Waits for `count` emails to `address` (with `subject`, when given) to be sent, on their outbox
 * rows, since the sender sends a moment after the request or job that queued them (#844).
 */
export async function awaitSentMailTo(address: string, count: number, subject?: string): Promise<CapturedMail[]> {
  return awaitSinkMail(address, `${String(count)} email(s) to ${address}${subject === undefined ? '' : ` "${subject}"`}`, (mail) => {
    const wanted = subject === undefined ? mail : mail.filter((one) => one.subject === subject);
    return wanted.length >= count ? wanted : undefined;
  });
}

/** The first email to `address` that `matches`, waited for as `awaitSentMailTo` waits. */
export async function awaitSentMailMatching(address: string, matches: (mail: CapturedMail) => boolean): Promise<CapturedMail> {
  return awaitSinkMail(address, `An email to ${address} that matches`, (mail) => mail.find(matches));
}

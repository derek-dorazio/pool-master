/**
 * An in-memory email outbox (#844), one object for both its ports (EmailMessageRepository and
 * EmailMessageDelivery), for service and sender tests that assert what the
 * outbox holds rather than which repository calls were made. These fakes pass the same contract
 * cases as their Prisma adapters (contracts/email-outbox.contract.integration).
 */

import type {
  EmailMessageClaim,
  EmailMessageDelivery,
  EmailMessageRecord,
  EmailMessageRecordResult,
  EmailMessageRecordState,
  EmailMessageRepository,
  EmailMessageState,
  EmailOptOutRepository,
  EmailSendSummary,
  FailedEmailKind,
  EmailSuppressionRepository,
  SentEmailContent,
} from '@poolmaster/shared/db';
import {
  EmailSubjectKind,
  DELIVERY_OUTCOME_FROM,
  EmailMessageStatus,
  type EmailSubject,
  type EmailSuppression,
  type EmailMessage,
  type EmailTemplateKey,
  type OptionalEmailCategory,
  emailRecipientKey,
} from '@poolmaster/shared/domain';

/** Accepted by the transport, whatever SES said after. */
const SENT_STATUSES: readonly EmailMessageStatus[] = [
  EmailMessageStatus.SENT,
  EmailMessageStatus.DELIVERED,
  EmailMessageStatus.BOUNCED,
  EmailMessageStatus.COMPLAINED,
];

const CLEARED_CONTENT = { subject: undefined, textBody: undefined, htmlBody: undefined, listUnsubscribeUrl: undefined };

export interface InMemoryEmailMessages extends EmailMessageRepository, EmailMessageDelivery {
  /** Every recorded email, in the order recorded. */
  rows: EmailMessage[];
  /** What each recorded email is about (#2418), by its id: its subject table's row. */
  abouts: Map<string, EmailSubject>;
  /** Claims this one email as `claimDue` claims a due one, for a test that seeds its outcome. */
  claim(id: string): EmailMessageClaim;
}

/** A subject compared in memory, its fields in one order whatever order they were written in. */
function aboutKey(about: object): string {
  return JSON.stringify(Object.entries(about).sort(([left], [right]) => left.localeCompare(right)));
}

/** The same email, as a subject table's unique key says: its template, recipient and subject. */
function sameEmail(row: EmailMessage, about: EmailSubject | undefined, input: EmailMessageRecord): boolean {
  return input.about.kind !== EmailSubjectKind.NONE
    && about !== undefined
    && row.templateKey === input.templateKey
    && row.recipientKey === emailRecipientKey({ userId: input.recipientUserId, email: input.recipientEmail })
    && aboutKey(about) === aboutKey(input.about);
}

export function inMemoryEmailMessages(now: () => Date = () => new Date()): InMemoryEmailMessages {
  const rows: EmailMessage[] = [];
  const abouts = new Map<string, EmailSubject>();
  let nextId = 1;

  function update(id: string, changes: Partial<EmailMessage>): void {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error(`No email message ${id}`);
    Object.assign(row, changes, { updatedAt: now() });
  }

  /** Every move email recorded, with its subject (#1735). */
  function moves() {
    return rows.flatMap((row) => {
      const about = abouts.get(row.id);
      return about?.kind === EmailSubjectKind.CONTEST_EVENT_RESCHEDULED ? [{ row, about }] : [];
    });
  }

  /** An outcome, written only while the email is still SENDING on the claim's attempt, as the adapter writes it (#3021). */
  function markClaimed(claim: EmailMessageClaim, changes: Partial<EmailMessage>): Promise<boolean> {
    const row = rows.find((candidate) => candidate.id === claim.id);
    if (row?.status !== EmailMessageStatus.SENDING || row.attempts !== claim.attempts) return Promise.resolve(false);
    update(claim.id, changes);
    return Promise.resolve(true);
  }

  /** Each kind's FAILED emails queued no earlier than its newest sent one, as the adapter judges them open. */
  function openFailures(): FailedEmailKind[] {
    const sends = rows.filter((row) => row.adminCopyOfEmailMessageId === undefined);
    const kinds = new Map<EmailTemplateKey, EmailMessage[]>();
    for (const row of sends) {
      if (row.status !== EmailMessageStatus.FAILED) continue;
      if (sends.some((other) => other.templateKey === row.templateKey && SENT_STATUSES.includes(other.status) && other.createdAt > row.createdAt)) continue;
      kinds.set(row.templateKey, [...kinds.get(row.templateKey) ?? [], row]);
    }
    return [...kinds].map(([templateKey, failed]) => {
      const newestQueuedAt = new Date(Math.max(...failed.map((row) => row.createdAt.getTime())));
      // Emails queued together tie: the error most of the failures share, then by its text.
      const sharedBy = (error: string | undefined) => failed.filter((row) => row.lastError === error).length;
      const [newest] = failed
        .filter((row) => row.createdAt.getTime() === newestQueuedAt.getTime())
        .sort((left, right) => sharedBy(right.lastError) - sharedBy(left.lastError) || (left.lastError ?? '').localeCompare(right.lastError ?? ''));
      return { templateKey, failedCount: failed.length, newestQueuedAt, newestError: newest.lastError ?? null };
    }).sort((left, right) => right.newestQueuedAt.getTime() - left.newestQueuedAt.getTime());
  }

  return {
    rows,
    abouts,
    findKindsWithOpenFailure: () => Promise.resolve(openFailures()),
    countKindsWithOpenFailure: () => Promise.resolve(openFailures().length),
    findById(id: string): Promise<EmailMessage | undefined> {
      const row = rows.find((candidate) => candidate.id === id);
      return Promise.resolve(row ? { ...row } : undefined);
    },
    async recordMany(inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]> {
      const states: EmailMessageRecordState[] = [];
      for (const input of inputs) {
        const { message, created } = await this.record(input);
        states.push({ id: message.id, status: message.status, skipReason: message.skipReason, created });
      }
      return states;
    },
    record(input: EmailMessageRecord): Promise<EmailMessageRecordResult> {
      const existing = rows.find((row) => sameEmail(row, abouts.get(row.id), input));
      if (existing) return Promise.resolve({ message: { ...existing }, created: false });
      const { dueAt, about, ...queued } = input.status === EmailMessageStatus.QUEUED
        ? input
        : { ...input, dueAt: undefined };
      const id = `email-${String(nextId++)}`;
      abouts.set(id, about);
      const message: EmailMessage = {
        ...queued,
        subjectKind: about.kind,
        recipientKey: emailRecipientKey({ userId: input.recipientUserId, email: input.recipientEmail }),
        id,
        createdAt: now(),
        updatedAt: now(),
        attempts: 0,
        nextAttemptAt: dueAt,
      };
      rows.push(message);
      return Promise.resolve({ message: { ...message }, created: true });
    },
    claimDue({ now: at, limit, claimUntil, firstTemplateKeys }): Promise<EmailMessage[]> {
      const isFirst = (row: EmailMessage) => (firstTemplateKeys.includes(row.templateKey) ? 0 : 1);
      const due = rows
        .filter((row) => (row.status === EmailMessageStatus.QUEUED || row.status === EmailMessageStatus.SENDING)
          && row.nextAttemptAt !== undefined && row.nextAttemptAt <= at)
        .sort((a, b) => isFirst(a) - isFirst(b)
          || (a.nextAttemptAt?.getTime() ?? 0) - (b.nextAttemptAt?.getTime() ?? 0))
        .slice(0, limit);
      for (const row of due) {
        update(row.id, { status: EmailMessageStatus.SENDING, attempts: row.attempts + 1, nextAttemptAt: claimUntil });
      }
      // Answered in the order recorded, as the adapter reads the claimed rows back.
      return Promise.resolve(rows.filter((row) => due.includes(row)).map((row) => ({ ...row })));
    },
    claim(id) {
      const attempts = (rows.find((candidate) => candidate.id === id)?.attempts ?? 0) + 1;
      update(id, { status: EmailMessageStatus.SENDING, attempts });
      return { id, attempts };
    },
    markSent(claim, sent) {
      return markClaimed(claim, {
        status: EmailMessageStatus.SENT,
        providerMessageId: sent.providerMessageId,
        sentAt: sent.sentAt,
        nextAttemptAt: undefined,
        ...(sent.clearContent ? CLEARED_CONTENT : {}),
      });
    },
    markRetry(claim, retry) {
      return markClaimed(claim, { status: EmailMessageStatus.QUEUED, nextAttemptAt: retry.nextAttemptAt, lastError: retry.error });
    },
    markThrottled(claim, nextAttemptAt) {
      return markClaimed(claim, { status: EmailMessageStatus.QUEUED, nextAttemptAt, attempts: claim.attempts - 1 });
    },
    markSkipped(claim, skipReason) {
      return markClaimed(claim, { status: EmailMessageStatus.SKIPPED, skipReason, nextAttemptAt: undefined, ...CLEARED_CONTENT });
    },
    markFailed(claim, failed) {
      return markClaimed(claim, {
        status: EmailMessageStatus.FAILED,
        nextAttemptAt: undefined,
        lastError: failed.error,
        ...(failed.clearContent ? CLEARED_CONTENT : {}),
      });
    },
    recordDeliveryOutcome(providerMessageId, outcome) {
      const row = rows.find((candidate) => candidate.providerMessageId === providerMessageId);
      const allowedFrom: readonly EmailMessageStatus[] = DELIVERY_OUTCOME_FROM[outcome.status];
      if (row && allowedFrom.includes(row.status)) {
        update(row.id, { status: outcome.status, ...(outcome.error === undefined ? {} : { lastError: outcome.error }) });
      }
      return Promise.resolve(row ? { ...row } : undefined);
    },
    clearContentCreatedBetween(from, before) {
      const old = rows.filter((row) => row.createdAt >= from && row.createdAt < before && row.subject !== undefined);
      for (const row of old) {
        update(row.id, CLEARED_CONTENT);
      }
      return Promise.resolve(old.length);
    },
    deleteBatchCreatedBefore(cutoff, limit) {
      // Oldest first, as the Prisma adapter takes them.
      const old = rows
        .filter((row) => row.createdAt < cutoff)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit);
      for (const row of old) {
        rows.splice(rows.indexOf(row), 1);
      }
      return Promise.resolve(old.length);
    },
    findEventsToldOfMoveSince({ sportEventIds, since }) {
      return Promise.resolve(new Set(moves().flatMap(({ row, about }) =>
        sportEventIds.includes(about.sportEventId) && row.createdAt >= since ? [about.sportEventId] : [])));
    },
    findLastToldStarts(sportEventIds) {
      // Newest last, so each event keeps its latest told move.
      return Promise.resolve(new Map(moves().sort((left, right) => left.row.createdAt.getTime() - right.row.createdAt.getTime()).flatMap(({ about }) =>
        sportEventIds.includes(about.sportEventId) ? [[about.sportEventId, about.startsAt] as const] : [])));
    },
    findLastToldStartOfContest({ contestId, sportEventId, exceptBackgroundJobId }) {
      const told = moves()
        .filter(({ about }) => about.contestId === contestId && about.sportEventId === sportEventId && about.backgroundJobId !== exceptBackgroundJobId)
        .sort((left, right) => left.row.createdAt.getTime() - right.row.createdAt.getTime());
      return Promise.resolve(told.at(-1)?.about.startsAt);
    },
    findLastToldLockOfContest({ contestId, sportEventId, exceptBackgroundJobId }) {
      const told = rows.flatMap((row) => {
        const about = abouts.get(row.id);
        return about?.kind === EmailSubjectKind.CONTEST_LOCK_MOVED && about.contestId === contestId && about.sportEventId === sportEventId && about.backgroundJobId !== exceptBackgroundJobId
          ? [{ row, about }]
          : [];
      }).sort((left, right) => left.row.createdAt.getTime() - right.row.createdAt.getTime()).at(-1);
      return Promise.resolve(told === undefined ? undefined : { locksAt: told.about.locksAt, toldAt: told.row.createdAt });
    },
    findTold({ templateKey, abouts: asked }) {
      const told = new Set(rows.flatMap((row) => {
        const about = abouts.get(row.id);
        return row.templateKey === templateKey && about !== undefined ? [aboutKey(about)] : [];
      }));
      return Promise.resolve(asked.map((about) => told.has(aboutKey(about))));
    },
    findLeaguesTold({ templateKey, abouts: asked }) {
      return Promise.resolve(asked.map((query) => new Set(rows.flatMap((row) => {
        const about = abouts.get(row.id);
        if (row.templateKey !== templateKey || about === undefined || !('leagueId' in about)) return [];
        const { leagueId, ...withoutLeague } = about;
        return aboutKey(withoutLeague) === aboutKey(query) ? [leagueId] : [];
      }))));
    },
    summarizeSentSince(since: Date): Promise<EmailSendSummary[]> {
      const summaries = new Map<EmailTemplateKey, EmailSendSummary>();
      for (const row of rows) {
        if (!row.sentAt || row.sentAt < since || !SENT_STATUSES.includes(row.status) || row.adminCopyOfEmailMessageId !== undefined) continue;
        const summary = summaries.get(row.templateKey) ?? { templateKey: row.templateKey, sentCount: 0, lastSentAt: row.sentAt };
        summary.sentCount += 1;
        if (row.sentAt > summary.lastSentAt) summary.lastSentAt = row.sentAt;
        if (row.htmlBody !== undefined && (!summary.previewSentAt || row.sentAt > summary.previewSentAt)) summary.previewSentAt = row.sentAt;
        summaries.set(row.templateKey, summary);
      }
      return Promise.resolve([...summaries.values()]);
    },
    findLatestSentWithContent(templateKey: EmailTemplateKey, since: Date): Promise<SentEmailContent | undefined> {
      let latest: SentEmailContent | undefined;
      for (const row of rows) {
        const { sentAt, subject, textBody, htmlBody } = row;
        if (row.templateKey !== templateKey || !SENT_STATUSES.includes(row.status) || row.adminCopyOfEmailMessageId !== undefined) continue;
        if (!sentAt || sentAt < since || subject === undefined || textBody === undefined || htmlBody === undefined) continue;
        if (latest && latest.sentAt >= sentAt) continue;
        latest = { id: row.id, templateKey, recipientEmail: row.recipientEmail, fromName: row.fromName, fromAddress: row.fromAddress, subject, textBody, htmlBody, sentAt };
      }
      return Promise.resolve(latest);
    },
    countRecordedByLeagueSince({ leagueId, templateKeys, since }) {
      return Promise.resolve(rows.filter((row) => row.leagueId === leagueId && templateKeys.includes(row.templateKey) && row.createdAt >= since).length);
    },
    findLatestStateByInvitations(invitationIds: string[], templateKey: EmailTemplateKey) {
      const latest = new Map<string, EmailMessageState>();
      for (const row of rows) {
        if (row.invitationId && invitationIds.includes(row.invitationId) && row.templateKey === templateKey) {
          latest.set(row.invitationId, { status: row.status, skipReason: row.skipReason });
        }
      }
      return Promise.resolve(latest);
    },
  };
}

export interface InMemoryEmailSuppressions extends EmailSuppressionRepository {
  rows: EmailSuppression[];
}

/** An in-memory EmailSuppressionRepository; the Prisma one is tested in email-outbox.integration. */
export function inMemoryEmailSuppressions(): InMemoryEmailSuppressions {
  const rows: EmailSuppression[] = [];
  return {
    rows,
    suppress({ email, suppressionReason, emailMessageId }) {
      const address = email.toLowerCase();
      if (!rows.some((row) => row.email === address)) {
        const at = new Date();
        rows.push({ id: `suppression-${String(rows.length + 1)}`, email: address, suppressionReason, emailMessageId, createdAt: at, updatedAt: at });
      }
      return Promise.resolve();
    },
    findByEmail(email) {
      const found = rows.find((row) => row.email === email.toLowerCase());
      return Promise.resolve(found ? { ...found } : undefined);
    },
    findSuppressedEmails(emails) {
      const asked = new Set(emails.map((email) => email.toLowerCase()));
      return Promise.resolve(new Set(rows.filter((row) => asked.has(row.email)).map((row) => row.email)));
    },
  };
}

export interface InMemoryEmailOptOuts extends EmailOptOutRepository {
  /** `${userId}:${category}` for every category a user turned off. */
  rows: Set<string>;
}

/** An in-memory EmailOptOutRepository; the Prisma one is tested in email-preferences.integration. */
export function inMemoryEmailOptOuts(): InMemoryEmailOptOuts {
  const rows = new Set<string>();
  const keyOf = (userId: string, category: OptionalEmailCategory) => `${userId}:${category}`;
  return {
    rows,
    findByUser(userId) {
      return Promise.resolve([...rows]
        .filter((row) => row.startsWith(`${userId}:`))
        .map((row) => row.slice(userId.length + 1) as OptionalEmailCategory));
    },
    isOptedOut(userId, category) {
      return Promise.resolve(rows.has(keyOf(userId, category)));
    },
    findOptedOutUsers(userIds, category) {
      return Promise.resolve(new Set(userIds.filter((userId) => rows.has(keyOf(userId, category)))));
    },
    setOptedOut(userId, category, optedOut) {
      if (optedOut) rows.add(keyOf(userId, category));
      else rows.delete(keyOf(userId, category));
      return Promise.resolve();
    },
  };
}

/**
 * Prisma adapter for EmailMessageRepository — the email outbox (#844).
 */

import type { EmailMessage as EmailMessageRow, Prisma, PrismaClient } from '@prisma/client';
import type {
  EmailMessageRecord,
  EmailMessageRecordResult,
  EmailMessageRecordState,
  EmailMessageRepository,
  EmailMessageState,
  EmailSendSummary,
  SentEmailContent,
} from '@poolmaster/shared/db';
import { randomUUID } from 'node:crypto';
import {
  DELIVERY_OUTCOME_FROM,
  EmailSubjectKind,
  EmailMessageStatus,
  EmailTemplateKey,
  type DeliveryOutcomeStatus,
  type EmailMessage,
  ContestEventChangeKind,
  type EmailSkipReason,
  emailRecipientKey,
} from '@poolmaster/shared/domain';
import { findEmailsBySubject, writeEmailSubjects, type EmailSubjectWrite, type TypedEmailSubjectKind } from './prisma-email-subjects';

const CLEARED_CONTENT = { subject: null, textBody: null, htmlBody: null, listUnsubscribeUrl: null };

/** An email the transport accepted, whatever SES reported about it after. */
const SENT_STATUSES = [
  EmailMessageStatus.SENT,
  EmailMessageStatus.DELIVERED,
  EmailMessageStatus.BOUNCED,
  EmailMessageStatus.COMPLAINED,
];

/**
 * Every template key, named so the (template_key, sent_at) index serves a read over all of them
 * as one range per key instead of a walk of the whole table (#1870).
 */
const ALL_TEMPLATE_KEYS = Object.values(EmailTemplateKey);

/** Not a root admin's copy of a send (#1870): copies are not sends. */
const NOT_ADMIN_COPY = { adminCopyOfEmailMessageId: null } as const;

/** A sent row whose content is still kept: subject and both bodies. */
const KEEPS_CONTENT = { subject: { not: null }, textBody: { not: null }, htmlBody: { not: null } } as const;

export class PrismaEmailMessageRepository implements EmailMessageRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findById(id: string): Promise<EmailMessage | undefined> {
    const row = await this.prisma.emailMessage.findUnique({ where: { id } });
    return row ? toEmailMessage(row) : undefined;
  }

  async record(input: EmailMessageRecord): Promise<EmailMessageRecordResult> {
    const [state] = await recordEmailMessages(this.prisma, [input]);
    const row = await this.prisma.emailMessage.findUniqueOrThrow({ where: { id: state.id } });
    return { message: toEmailMessage(row), created: state.created };
  }

  async recordMany(inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]> {
    return recordEmailMessages(this.prisma, inputs);
  }

  async claimDue(claim: {
    now: Date;
    limit: number;
    claimUntil: Date;
    firstTemplateKeys: readonly EmailTemplateKey[];
  }): Promise<EmailMessage[]> {
    const { now, limit, claimUntil } = claim;
    const firstKeys = [...claim.firstTemplateKeys];
    return this.prisma.$transaction(async (tx) => {
      // SKIP LOCKED: two senders (prod runs two tasks) never claim the same row.
      // poolmaster-allow-raw-sql: claims due rows with FOR UPDATE SKIP LOCKED: Prisma can't lock rows or skip locked ones
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "email_messages"
        WHERE "status" IN ('QUEUED', 'SENDING') AND "next_attempt_at" <= ${now}
        ORDER BY ("template_key"::text = ANY(${firstKeys}::text[])) DESC, "next_attempt_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return [];
      const ids = due.map((row) => row.id);
      await tx.emailMessage.updateMany({
        where: { id: { in: ids } },
        data: {
          status: EmailMessageStatus.SENDING,
          attempts: { increment: 1 },
          nextAttemptAt: claimUntil,
        },
      });
      const rows = await tx.emailMessage.findMany({
        where: { id: { in: ids } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map(toEmailMessage);
    });
  }

  async markSent(id: string, sent: { providerMessageId?: string; sentAt: Date; clearContent: boolean }): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: {
        status: EmailMessageStatus.SENT,
        providerMessageId: sent.providerMessageId ?? null,
        sentAt: sent.sentAt,
        nextAttemptAt: null,
        ...(sent.clearContent ? CLEARED_CONTENT : {}),
      },
    });
  }

  async markRetry(id: string, retry: { nextAttemptAt: Date; error: string }): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.QUEUED, nextAttemptAt: retry.nextAttemptAt, lastError: retry.error },
    });
  }

  async markThrottled(id: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.QUEUED, nextAttemptAt, attempts: { decrement: 1 } },
    });
  }

  async markSkipped(id: string, skipReason: EmailSkipReason): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.SKIPPED, skipReason, nextAttemptAt: null, ...CLEARED_CONTENT },
    });
  }

  async markFailed(id: string, failed: { error: string; clearContent: boolean }): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: {
        status: EmailMessageStatus.FAILED,
        nextAttemptAt: null,
        lastError: failed.error,
        ...(failed.clearContent ? CLEARED_CONTENT : {}),
      },
    });
  }

  async recordDeliveryOutcome(
    providerMessageId: string,
    outcome: { status: DeliveryOutcomeStatus; error?: string },
  ): Promise<EmailMessage | undefined> {
    await this.prisma.emailMessage.updateMany({
      where: { providerMessageId, status: { in: [...DELIVERY_OUTCOME_FROM[outcome.status]] } },
      data: {
        status: outcome.status,
        ...(outcome.error === undefined ? {} : { lastError: outcome.error }),
      },
    });
    const row = await this.prisma.emailMessage.findFirst({ where: { providerMessageId } });
    return row ? toEmailMessage(row) : undefined;
  }

  async clearContentCreatedBetween(from: Date, before: Date): Promise<number> {
    const { count } = await this.prisma.emailMessage.updateMany({
      where: { createdAt: { gte: from, lt: before }, subject: { not: null } },
      data: CLEARED_CONTENT,
    });
    return count;
  }

  async deleteBatchCreatedBefore(cutoff: Date, limit: number): Promise<number> {
    const batch = await this.prisma.emailMessage.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    if (batch.length === 0) return 0;
    const { count } = await this.prisma.emailMessage.deleteMany({
      where: { id: { in: batch.map((row) => row.id) } },
    });
    return count;
  }

  async existsForContest(query: { contestId: string; templateKey: EmailTemplateKey; noticeAbout: string }): Promise<boolean> {
    const row = await this.prisma.emailMessage.findFirst({
      where: { contestId: query.contestId, templateKey: query.templateKey, noticeAbout: query.noticeAbout },
      select: { id: true },
    });
    return row !== null;
  }

  async findEventsToldOfChangeSince(query: { sportEventIds: readonly string[]; eventChangeKind: ContestEventChangeKind; since: Date }): Promise<Set<string>> {
    const rows = await this.prisma.emailMessage.findMany({
      where: { sportEventId: { in: [...query.sportEventIds] }, eventChangeKind: query.eventChangeKind, createdAt: { gte: query.since } },
      distinct: ['sportEventId'],
      select: { sportEventId: true },
    });
    return new Set(rows.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])));
  }

  async findLastToldStarts(sportEventIds: readonly string[]): Promise<Map<string, Date>> {
    if (sportEventIds.length === 0) return new Map();
    // Grouped in the database by event and told start, so a move told to many members is one row,
    // not one per member and contest; each event keeps the start of its latest group.
    const groups = await this.prisma.emailMessage.groupBy({
      by: ['sportEventId', 'eventStartsAt'],
      where: { sportEventId: { in: [...sportEventIds] }, eventChangeKind: ContestEventChangeKind.RESCHEDULED, eventStartsAt: { not: null } },
      _max: { createdAt: true },
    });
    const latest = new Map<string, { startsAt: Date; toldAt: Date }>();
    for (const group of groups) {
      const toldAt = group._max.createdAt;
      if (group.sportEventId === null || group.eventStartsAt === null || toldAt === null) continue;
      const kept = latest.get(group.sportEventId);
      if (kept === undefined || toldAt > kept.toldAt) latest.set(group.sportEventId, { startsAt: group.eventStartsAt, toldAt });
    }
    return new Map([...latest].map(([sportEventId, { startsAt }]) => [sportEventId, startsAt]));
  }

  async findLeagueIdsByNotice(query: { templateKey: EmailTemplateKey; noticeAbouts: readonly string[] }): Promise<Map<string, Set<string>>> {
    const recorded = new Map(query.noticeAbouts.map((about) => [about, new Set<string>()]));
    if (recorded.size === 0) return recorded;
    const rows = await this.prisma.emailMessage.findMany({
      where: { templateKey: query.templateKey, noticeAbout: { in: [...recorded.keys()] }, leagueId: { not: null } },
      distinct: ['noticeAbout', 'leagueId'],
      select: { noticeAbout: true, leagueId: true },
    });
    for (const row of rows) {
      if (row.noticeAbout !== null && row.leagueId !== null) recorded.get(row.noticeAbout)?.add(row.leagueId);
    }
    return recorded;
  }

  async summarizeSentSince(since: Date): Promise<EmailSendSummary[]> {
    const sent = { templateKey: { in: ALL_TEMPLATE_KEYS }, sentAt: { gte: since }, status: { in: SENT_STATUSES }, ...NOT_ADMIN_COPY };
    const [counts, previews] = await Promise.all([
      this.prisma.emailMessage.groupBy({
        by: ['templateKey'],
        where: sent,
        _count: { _all: true },
        _max: { sentAt: true },
      }),
      this.prisma.emailMessage.groupBy({
        by: ['templateKey'],
        where: { ...sent, ...KEEPS_CONTENT },
        _max: { sentAt: true },
      }),
    ]);
    const previewSentAt = new Map(previews.map((row) => [row.templateKey, row._max.sentAt ?? undefined]));
    return counts.flatMap((row) => (row._max.sentAt === null ? [] : [{
      templateKey: row.templateKey,
      sentCount: row._count._all,
      lastSentAt: row._max.sentAt,
      previewSentAt: previewSentAt.get(row.templateKey),
    }]));
  }

  async findLatestSentWithContent(templateKey: EmailTemplateKey, since: Date): Promise<SentEmailContent | undefined> {
    const row = await this.prisma.emailMessage.findFirst({
      where: { templateKey, sentAt: { gte: since }, status: { in: SENT_STATUSES }, ...NOT_ADMIN_COPY, ...KEEPS_CONTENT },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        templateKey: true,
        recipientEmail: true,
        fromName: true,
        fromAddress: true,
        subject: true,
        textBody: true,
        htmlBody: true,
        sentAt: true,
      },
    });
    if (row === null) return undefined;
    const { subject, textBody, htmlBody, sentAt } = row;
    // The where clause asked for every one of these; a null here would be a row changed between.
    if (subject === null || textBody === null || htmlBody === null || sentAt === null) return undefined;
    return { ...row, subject, textBody, htmlBody, sentAt };
  }

  async findLatestStateByInvitations(
    invitationIds: string[],
    templateKey: EmailTemplateKey,
  ): Promise<Map<string, EmailMessageState>> {
    if (invitationIds.length === 0) return new Map();
    const rows = await this.prisma.emailMessage.findMany({
      where: { invitationId: { in: invitationIds }, templateKey },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { invitationId: true, status: true, skipReason: true },
    });
    const latest = new Map<string, EmailMessageState>();
    for (const row of rows) {
      if (row.invitationId && !latest.has(row.invitationId)) {
        latest.set(row.invitationId, { status: row.status, skipReason: row.skipReason ?? undefined });
      }
    }
    return latest;
  }
}

/**
 * `recordMany` on any client, so a caller can record its emails in its own transaction with the
 * rows they are about (#1357). An email with a typed subject (#2418) is written with its subject
 * in that subject's table, whose unique key refuses a repeat: a repeat's row is removed again in
 * the same transaction, and the email recorded before answers for it.
 */
export async function recordEmailMessages(
  db: PrismaClient | Prisma.TransactionClient,
  inputs: readonly EmailMessageRecord[],
): Promise<EmailMessageRecordState[]> {
  if (inputs.length === 0) return [];
  return '$transaction' in db ? db.$transaction((tx) => recordIn(tx, inputs)) : recordIn(db, inputs);
}

const STATE = { id: true, idempotencyKey: true, status: true, skipReason: true } as const;
type StateRow = Prisma.EmailMessageGetPayload<{ select: typeof STATE }>;

async function recordIn(db: Prisma.TransactionClient, inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]> {
  const ids = inputs.map(() => randomUUID());
  // One write answering the rows it wrote, ids and status only.
  const written = await db.emailMessage.createManyAndReturn({
    data: inputs.map((input, index) => toCreateData(input, ids[index])),
    skipDuplicates: true,
    select: STATE,
  });
  const writtenIds = new Set(written.map((row) => row.id));

  // Each typed subject in its table, one statement a kind: a repeat writes no subject, so its row goes again.
  const typed = new Map<TypedEmailSubjectKind, EmailSubjectWrite[]>();
  inputs.forEach((input, index) => {
    if (input.about.kind === EmailSubjectKind.NONE || !writtenIds.has(ids[index])) return;
    typed.set(input.about.kind, [...typed.get(input.about.kind) ?? [], subjectWrite(input, ids[index])]);
  });
  const repeats = new Map<TypedEmailSubjectKind, EmailSubjectWrite[]>();
  for (const [kind, rows] of typed) {
    const subjectWritten = await writeEmailSubjects(db, kind, rows);
    const refused = rows.filter((row) => !subjectWritten.has(row.emailMessageId));
    if (refused.length > 0) repeats.set(kind, refused);
  }
  const removed = [...repeats.values()].flat().map((row) => row.emailMessageId);
  if (removed.length > 0) {
    await db.emailMessage.deleteMany({ where: { id: { in: removed } } });
    for (const id of removed) writtenIds.delete(id);
  }

  // The email each repeat repeats, by its subject or (untyped) its idempotency key.
  const repeatOf = new Map<string, string>();
  for (const [kind, rows] of repeats) {
    const found = await findEmailsBySubject(db, kind, rows);
    const byKey = new Map(found.filter((row) => !removed.includes(row.emailMessageId)).map((row) => [subjectMatchKey(row), row.emailMessageId]));
    for (const row of rows) {
      const earlier = byKey.get(subjectMatchKey(row));
      if (earlier !== undefined) repeatOf.set(row.emailMessageId, earlier);
    }
  }
  const unkeyed = inputs.flatMap((input, index) => (writtenIds.has(ids[index]) || input.idempotencyKey === undefined ? [] : [input.idempotencyKey]));
  const earlierIds = [...new Set(repeatOf.values())].filter((id) => !writtenIds.has(id));
  const stored: StateRow[] = unkeyed.length === 0 && earlierIds.length === 0 ? [] : await db.emailMessage.findMany({
    where: { OR: [{ idempotencyKey: { in: [...new Set(unkeyed)] } }, { id: { in: earlierIds } }] },
    select: STATE,
  });
  const byId = new Map([...stored, ...written].map((row) => [row.id, row]));
  const byIdempotencyKey = new Map([...stored, ...written].flatMap((row) => (row.idempotencyKey === null ? [] : [[row.idempotencyKey, row] as const])));
  return inputs.map((input, index) => {
    const id = ids[index];
    if (writtenIds.has(id)) {
      const row = byId.get(id);
      if (!row) throw new Error(`Email ${id} was written but not answered`);
      return { id, status: row.status, skipReason: row.skipReason ?? undefined, created: true };
    }
    const earlier = input.idempotencyKey === undefined ? byId.get(repeatOf.get(id) ?? '') : byIdempotencyKey.get(input.idempotencyKey);
    if (!earlier) throw new Error(`Email ${id} was neither written nor found`);
    return { id: earlier.id, status: earlier.status, skipReason: earlier.skipReason ?? undefined, created: false };
  });
}

function subjectWrite(input: EmailMessageRecord, emailMessageId: string): EmailSubjectWrite {
  return { emailMessageId, templateKey: input.templateKey, recipientKey: recipientKeyOf(input), about: input.about };
}

function recipientKeyOf(input: EmailMessageRecord): string {
  return emailRecipientKey({ userId: input.recipientUserId, email: input.recipientEmail });
}

/** A repeat and the email it repeats compared in memory: a map key only, never stored or parsed. */
function subjectMatchKey(row: Omit<EmailSubjectWrite, 'emailMessageId'>): string {
  return JSON.stringify([row.templateKey, row.recipientKey, row.about]);
}

function toEmailMessage(row: EmailMessageRow): EmailMessage {
  return {
    id: row.id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    templateKey: row.templateKey,
    recipientUserId: row.recipientUserId ?? undefined,
    recipientEmail: row.recipientEmail,
    leagueId: row.leagueId ?? undefined,
    contestId: row.contestId ?? undefined,
    entryId: row.entryId ?? undefined,
    invitationId: row.invitationId ?? undefined,
    sportEventId: row.sportEventId ?? undefined,
    eventChangeKind: row.eventChangeKind ?? undefined,
    eventStartsAt: row.eventStartsAt ?? undefined,
    subjectKind: row.subjectKind,
    recipientKey: row.recipientKey,
    adminCopyOfEmailMessageId: row.adminCopyOfEmailMessageId ?? undefined,
    idempotencyKey: row.idempotencyKey ?? undefined,
    noticeAbout: row.noticeAbout ?? undefined,
    fromName: row.fromName,
    fromAddress: row.fromAddress,
    subject: row.subject ?? undefined,
    textBody: row.textBody ?? undefined,
    htmlBody: row.htmlBody ?? undefined,
    listUnsubscribeUrl: row.listUnsubscribeUrl ?? undefined,
    status: row.status,
    skipReason: row.skipReason ?? undefined,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt ?? undefined,
    lastError: row.lastError ?? undefined,
    providerMessageId: row.providerMessageId ?? undefined,
    sentAt: row.sentAt ?? undefined,
  };
}

/** An email's outbox row as written: its content only when it is queued. */
function toCreateData(input: EmailMessageRecord, id: string): Prisma.EmailMessageCreateManyInput {
  const base = {
    id,
    templateKey: input.templateKey,
    subjectKind: input.about.kind,
    recipientKey: recipientKeyOf(input),
    adminCopyOfEmailMessageId: input.adminCopyOfEmailMessageId,
    recipientUserId: input.recipientUserId,
    recipientEmail: input.recipientEmail,
    leagueId: input.leagueId,
    contestId: input.contestId,
    entryId: input.entryId,
    invitationId: input.invitationId,
    sportEventId: input.sportEventId,
    eventChangeKind: input.eventChangeKind,
    eventStartsAt: input.eventStartsAt,
    idempotencyKey: input.idempotencyKey,
    noticeAbout: input.noticeAbout,
    fromName: input.fromName,
    fromAddress: input.fromAddress,
    status: input.status,
  };
  return input.status === EmailMessageStatus.QUEUED
    ? {
      ...base,
      subject: input.subject,
      textBody: input.textBody,
      htmlBody: input.htmlBody,
      listUnsubscribeUrl: input.listUnsubscribeUrl,
      nextAttemptAt: input.dueAt,
    }
    : { ...base, skipReason: input.skipReason };
}

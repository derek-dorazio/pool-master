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
  type EmailLeagueSubjectQuery,
  type EmailSkipReason,
  type EmailSubject,
  emailRecipientKey,
} from '@poolmaster/shared/domain';
import {
  findEmailsBySubject,
  findSubjectsTold,
  writeEmailSubjects,
  type EmailSubjectMatch,
  type EmailSubjectWrite,
  type TypedEmailSubjectKind,
} from './prisma-email-subjects';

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
    // The write answers the whole row, so the email recorded is not read again (#2418).
    const [recorded] = await this.prisma.$transaction((tx) => recordIn(tx, [input], {
      write: (data) => tx.emailMessage.createManyAndReturn({ data }),
      read: (ids) => tx.emailMessage.findMany({ where: { id: { in: ids } } }),
    }));
    return { message: toEmailMessage(recorded.row), created: recorded.created };
  }

  async recordMany(inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]> {
    return recordEmailMessages(this.prisma, inputs);
  }

  /**
   * Unguarded: the rows were picked by their status FOR UPDATE SKIP LOCKED in this same
   * transaction, so no other task can move them before this write.
   */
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

  /**
   * Unguarded: a known race, #3021. Written by the sender that claimed the row SENDING, but not
   * guarded on that claim: a sender whose claim ran out can write after the re-claimer finished,
   * so a late markRetry can put a SENT row back to QUEUED and the email goes out twice.
   */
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

  /**
   * Unguarded: a known race, #3021. Written by the sender that claimed the row SENDING, but not
   * guarded on that claim: a sender whose claim ran out can write after the re-claimer finished,
   * so a late markRetry can put a SENT row back to QUEUED and the email goes out twice.
   */
  async markRetry(id: string, retry: { nextAttemptAt: Date; error: string }): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.QUEUED, nextAttemptAt: retry.nextAttemptAt, lastError: retry.error },
    });
  }

  /**
   * Unguarded: a known race, #3021. Written by the sender that claimed the row SENDING, but not
   * guarded on that claim: a sender whose claim ran out can write after the re-claimer finished,
   * so a late markRetry can put a SENT row back to QUEUED and the email goes out twice.
   */
  async markThrottled(id: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.QUEUED, nextAttemptAt, attempts: { decrement: 1 } },
    });
  }

  /**
   * Unguarded: a known race, #3021. Written by the sender that claimed the row SENDING, but not
   * guarded on that claim: a sender whose claim ran out can write after the re-claimer finished,
   * so a late markRetry can put a SENT row back to QUEUED and the email goes out twice.
   */
  async markSkipped(id: string, skipReason: EmailSkipReason): Promise<void> {
    await this.prisma.emailMessage.update({
      where: { id },
      data: { status: EmailMessageStatus.SKIPPED, skipReason, nextAttemptAt: null, ...CLEARED_CONTENT },
    });
  }

  /**
   * Unguarded: a known race, #3021. Written by the sender that claimed the row SENDING, but not
   * guarded on that claim: a sender whose claim ran out can write after the re-claimer finished,
   * so a late markRetry can put a SENT row back to QUEUED and the email goes out twice.
   */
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

  async findEventsToldOfMoveSince(query: { sportEventIds: readonly string[]; since: Date }): Promise<Set<string>> {
    if (query.sportEventIds.length === 0) return new Set();
    const rows = await this.prisma.emailSubjectContestEventRescheduled.findMany({
      where: { sportEventId: { in: [...query.sportEventIds] }, createdAt: { gte: query.since } },
      distinct: ['sportEventId'],
      select: { sportEventId: true },
    });
    return new Set(rows.map((row) => row.sportEventId));
  }

  async findLastToldStarts(sportEventIds: readonly string[]): Promise<Map<string, Date>> {
    if (sportEventIds.length === 0) return new Map();
    // Grouped in the database by event and told start, so a move told to many members is one row,
    // not one per member and contest; each event keeps the start of its latest group.
    const groups = await this.prisma.emailSubjectContestEventRescheduled.groupBy({
      by: ['sportEventId', 'startsAt'],
      where: { sportEventId: { in: [...sportEventIds] } },
      _max: { createdAt: true },
    });
    const latest = new Map<string, { startsAt: Date; toldAt: Date }>();
    for (const group of groups) {
      const toldAt = group._max.createdAt;
      if (toldAt === null) continue;
      const kept = latest.get(group.sportEventId);
      if (kept === undefined || toldAt > kept.toldAt) latest.set(group.sportEventId, { startsAt: group.startsAt, toldAt });
    }
    return new Map([...latest].map(([sportEventId, { startsAt }]) => [sportEventId, startsAt]));
  }

  async findTold(query: { templateKey: EmailTemplateKey; abouts: readonly EmailSubject[] }): Promise<boolean[]> {
    const told = new Set((await this.subjectsTold(query.templateKey, query.abouts)).map(aboutKey));
    return query.abouts.map((about) => told.has(aboutKey(about)));
  }

  async findLeaguesTold(query: { templateKey: EmailTemplateKey; abouts: readonly EmailLeagueSubjectQuery[] }): Promise<Set<string>[]> {
    const leagues = new Map<string, Set<string>>();
    for (const about of await this.subjectsTold(query.templateKey, query.abouts)) {
      if (!('leagueId' in about)) continue;
      const { leagueId, ...withoutLeague } = about;
      const key = aboutKey(withoutLeague);
      leagues.set(key, (leagues.get(key) ?? new Set()).add(leagueId));
    }
    return query.abouts.map((about) => new Set(leagues.get(aboutKey(about))));
  }

  /** The subjects told among `abouts`, one read a subject kind. */
  private async subjectsTold(templateKey: EmailTemplateKey, abouts: readonly EmailSubjectMatch[]): Promise<EmailSubject[]> {
    const byKind = new Map<TypedEmailSubjectKind, EmailSubjectMatch[]>();
    for (const about of abouts) {
      if (about.kind === EmailSubjectKind.NONE) continue;
      byKind.set(about.kind, [...byKind.get(about.kind) ?? [], about]);
    }
    const told = await Promise.all([...byKind].map(([kind, matches]) => findSubjectsTold(this.prisma, kind, templateKey, matches)));
    return told.flat();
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
  const states = (tx: Prisma.TransactionClient) => recordIn(tx, inputs, {
    write: (data) => tx.emailMessage.createManyAndReturn({ data, select: STATE }),
    read: (ids) => tx.emailMessage.findMany({ where: { id: { in: ids } }, select: STATE }),
  });
  const recorded = await ('$transaction' in db ? db.$transaction(states) : states(db));
  return recorded.map(({ id, status, skipReason, created }) => ({ id, status, skipReason, created }));
}

const STATE = { id: true, status: true, skipReason: true } as const;
type StateRow = Prisma.EmailMessageGetPayload<{ select: typeof STATE }>;

/**
 * How a record answers its emails: a batch only their ids and status (`STATE`), one email its
 * whole row. `write` writes the rows given, `read` reads the earlier emails repeats repeat.
 */
interface RecordRows<Row extends StateRow> {
  write(data: Prisma.EmailMessageCreateManyInput[]): Promise<Row[]>;
  read(ids: string[]): Promise<Row[]>;
}

async function recordIn<Row extends StateRow>(
  db: Prisma.TransactionClient,
  inputs: readonly EmailMessageRecord[],
  rows: RecordRows<Row>,
): Promise<(EmailMessageRecordState & { row: Row })[]> {
  const ids = inputs.map(() => randomUUID());
  // One write answering the rows it wrote.
  const written = await rows.write(inputs.map((input, index) => toCreateData(input, ids[index])));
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

  // The email each repeat repeats, by its subject.
  const repeatOf = new Map<string, string>();
  for (const [kind, rows] of repeats) {
    const found = await findEmailsBySubject(db, kind, rows);
    const byKey = new Map(found.filter((row) => !removed.includes(row.emailMessageId)).map((row) => [subjectMatchKey(row), row.emailMessageId]));
    for (const row of rows) {
      const earlier = byKey.get(subjectMatchKey(row));
      if (earlier !== undefined) repeatOf.set(row.emailMessageId, earlier);
    }
  }
  const earlierIds = [...new Set(repeatOf.values())].filter((id) => !writtenIds.has(id));
  const stored = earlierIds.length === 0 ? [] : await rows.read(earlierIds);
  const byId = new Map([...stored, ...written].map((row) => [row.id, row]));
  return ids.map((id) => {
    if (writtenIds.has(id)) {
      const row = byId.get(id);
      if (!row) throw new Error(`Email ${id} was written but not answered`);
      return { id, status: row.status, skipReason: row.skipReason ?? undefined, created: true, row };
    }
    const earlier = byId.get(repeatOf.get(id) ?? '');
    if (!earlier) throw new Error(`Email ${id} was neither written nor found`);
    return { id: earlier.id, status: earlier.status, skipReason: earlier.skipReason ?? undefined, created: false, row: earlier };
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
  return JSON.stringify([row.templateKey, row.recipientKey, aboutKey(row.about)]);
}

/**
 * A subject compared in memory, its fields in one order whatever order they were written in: a
 * map key only, never stored or parsed.
 */
function aboutKey(about: EmailSubjectMatch): string {
  return JSON.stringify(Object.entries(about).sort(([left], [right]) => left.localeCompare(right)));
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
    subjectKind: row.subjectKind,
    recipientKey: row.recipientKey,
    adminCopyOfEmailMessageId: row.adminCopyOfEmailMessageId ?? undefined,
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
    adminCopyOfEmailMessageId: input.adminCopyOfEmailMessageId ?? null,
    recipientUserId: input.recipientUserId ?? null,
    recipientEmail: input.recipientEmail,
    leagueId: input.leagueId ?? null,
    contestId: input.contestId ?? null,
    entryId: input.entryId ?? null,
    invitationId: input.invitationId ?? null,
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
      listUnsubscribeUrl: input.listUnsubscribeUrl ?? null,
      nextAttemptAt: input.dueAt,
    }
    : { ...base, skipReason: input.skipReason };
}

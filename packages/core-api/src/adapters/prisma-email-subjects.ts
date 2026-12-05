/**
 * The outbox's subject tables (#2418): one per kind of thing a system email is about, each with
 * the email's template and recipient, whose unique key records the same email once. A repeat
 * writes nothing (ON CONFLICT DO NOTHING), so it never aborts a surrounding transaction.
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import { EmailSubjectKind, type EmailSubject, type EmailSubjectOf, type EmailTemplateKey } from '@poolmaster/shared/domain';

type Db = PrismaClient | Prisma.TransactionClient;

/** A kind with a subject table: every kind but NONE. */
export type TypedEmailSubjectKind = Exclude<EmailSubjectKind, typeof EmailSubjectKind.NONE>;

/** One email's subject, as its table compares it: the template, the recipient and what it is about. */
export interface EmailSubjectKey {
  templateKey: EmailTemplateKey;
  recipientKey: string;
  about: EmailSubject;
}

/** One email's subject to write. */
export interface EmailSubjectWrite extends EmailSubjectKey {
  emailMessageId: string;
}

const WRITTEN = { emailMessageId: true } as const;
const FOUND = { emailMessageId: true, templateKey: true, recipientKey: true } as const;

/** `subject` as the kind its table holds; any other is a caller's mistake. */
function subjectOf<Kind extends TypedEmailSubjectKind>(kind: Kind, subject: EmailSubject): EmailSubjectOf<Kind> {
  if (subject.kind !== kind) throw new Error(`An email subject of kind ${subject.kind} was written as ${kind}`);
  return subject as EmailSubjectOf<Kind>;
}

function keyOf(row: EmailSubjectWrite, kind: TypedEmailSubjectKind) {
  return { emailMessageId: row.emailMessageId, subjectKind: kind, templateKey: row.templateKey, recipientKey: row.recipientKey };
}

function ids(rows: readonly { emailMessageId: string }[]): Set<string> {
  return new Set(rows.map((row) => row.emailMessageId));
}

function foundOf(row: { emailMessageId: string; templateKey: EmailTemplateKey; recipientKey: string }) {
  return { emailMessageId: row.emailMessageId, templateKey: row.templateKey, recipientKey: row.recipientKey };
}

/**
 * Writes the subjects of one kind in one statement; answers the ids of the emails whose subject was
 * written. A subject already recorded for its template and recipient writes nothing.
 */
export async function writeEmailSubjects(db: Db, kind: TypedEmailSubjectKind, rows: readonly EmailSubjectWrite[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  switch (kind) {
    case EmailSubjectKind.LEAGUE_INVITATION_CODE:
      return ids(await db.emailSubjectLeagueInvitationCode.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION_CODE, row.about);
          return { ...keyOf(row, kind), leagueInvitationId: s.leagueInvitationId, inviteCode: s.inviteCode };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_INVITATION:
      return ids(await db.emailSubjectLeagueInvitation.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION, row.about);
          return { ...keyOf(row, kind), leagueInvitationId: s.leagueInvitationId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.OWNER_INVITATION_CODE:
      return ids(await db.emailSubjectOwnerInvitationCode.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION_CODE, row.about);
          return { ...keyOf(row, kind), squadOwnerInvitationId: s.squadOwnerInvitationId, inviteCode: s.inviteCode };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.OWNER_INVITATION:
      return ids(await db.emailSubjectOwnerInvitation.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION, row.about);
          return { ...keyOf(row, kind), squadOwnerInvitationId: s.squadOwnerInvitationId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.PASSWORD_RESET_TOKEN:
      return ids(await db.emailSubjectPasswordResetToken.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.PASSWORD_RESET_TOKEN, row.about);
          return { ...keyOf(row, kind), passwordResetTokenId: s.passwordResetTokenId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN:
      return ids(await db.emailSubjectEmailChangeUndoToken.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, row.about);
          return { ...keyOf(row, kind), emailChangeUndoTokenId: s.emailChangeUndoTokenId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.LEAGUE_YEAR:
      return ids(await db.emailSubjectLeagueYear.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_YEAR, row.about);
          return { ...keyOf(row, kind), leagueId: s.leagueId, championshipYear: s.championshipYear };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST:
      return ids(await db.emailSubjectContest.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_EVENT:
      return ids(await db.emailSubjectContestEvent.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, sportEventId: s.sportEventId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_ENTRIES_LIMIT:
      return ids(await db.emailSubjectContestEntriesLimit.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ENTRIES_LIMIT, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, entriesPerContest: s.entriesPerContest };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.CONTEST_RESETTLE:
      return ids(await db.emailSubjectContestResettle.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_RESETTLE, row.about);
          return { ...keyOf(row, kind), contestId: s.contestId, backgroundJobId: s.backgroundJobId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.ENTRY:
      return ids(await db.emailSubjectEntry.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.ENTRY, row.about);
          return { ...keyOf(row, kind), entryId: s.entryId };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
    case EmailSubjectKind.ENTRY_SUBMISSION:
      return ids(await db.emailSubjectEntrySubmission.createManyAndReturn({
        data: rows.map((row) => {
          const s = subjectOf(EmailSubjectKind.ENTRY_SUBMISSION, row.about);
          return { ...keyOf(row, kind), entryId: s.entryId, sportEventId: s.sportEventId, submittedAt: s.submittedAt };
        }),
        skipDuplicates: true,
        select: WRITTEN,
      }));
  }
}

/**
 * The recorded emails of one kind whose template, recipient and subject match one of `keys`, in
 * one statement: their ids, with what they matched.
 */
export async function findEmailsBySubject(db: Db, kind: TypedEmailSubjectKind, keys: readonly EmailSubjectKey[]): Promise<EmailSubjectWrite[]> {
  if (keys.length === 0) return [];
  switch (kind) {
    case EmailSubjectKind.LEAGUE_INVITATION_CODE:
      return (await db.emailSubjectLeagueInvitationCode.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION_CODE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueInvitationId: s.leagueInvitationId, inviteCode: s.inviteCode };
        }) },
        select: { ...FOUND, leagueInvitationId: true, inviteCode: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueInvitationId: row.leagueInvitationId, inviteCode: row.inviteCode } }));
    case EmailSubjectKind.LEAGUE_INVITATION:
      return (await db.emailSubjectLeagueInvitation.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_INVITATION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueInvitationId: s.leagueInvitationId };
        }) },
        select: { ...FOUND, leagueInvitationId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueInvitationId: row.leagueInvitationId } }));
    case EmailSubjectKind.OWNER_INVITATION_CODE:
      return (await db.emailSubjectOwnerInvitationCode.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION_CODE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, squadOwnerInvitationId: s.squadOwnerInvitationId, inviteCode: s.inviteCode };
        }) },
        select: { ...FOUND, squadOwnerInvitationId: true, inviteCode: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, squadOwnerInvitationId: row.squadOwnerInvitationId, inviteCode: row.inviteCode } }));
    case EmailSubjectKind.OWNER_INVITATION:
      return (await db.emailSubjectOwnerInvitation.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.OWNER_INVITATION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, squadOwnerInvitationId: s.squadOwnerInvitationId };
        }) },
        select: { ...FOUND, squadOwnerInvitationId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, squadOwnerInvitationId: row.squadOwnerInvitationId } }));
    case EmailSubjectKind.PASSWORD_RESET_TOKEN:
      return (await db.emailSubjectPasswordResetToken.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.PASSWORD_RESET_TOKEN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, passwordResetTokenId: s.passwordResetTokenId };
        }) },
        select: { ...FOUND, passwordResetTokenId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, passwordResetTokenId: row.passwordResetTokenId } }));
    case EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN:
      return (await db.emailSubjectEmailChangeUndoToken.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, emailChangeUndoTokenId: s.emailChangeUndoTokenId };
        }) },
        select: { ...FOUND, emailChangeUndoTokenId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, emailChangeUndoTokenId: row.emailChangeUndoTokenId } }));
    case EmailSubjectKind.LEAGUE_YEAR:
      return (await db.emailSubjectLeagueYear.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.LEAGUE_YEAR, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, leagueId: s.leagueId, championshipYear: s.championshipYear };
        }) },
        select: { ...FOUND, leagueId: true, championshipYear: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, leagueId: row.leagueId, championshipYear: row.championshipYear } }));
    case EmailSubjectKind.CONTEST:
      return (await db.emailSubjectContest.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId };
        }) },
        select: { ...FOUND, contestId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId } }));
    case EmailSubjectKind.CONTEST_EVENT:
      return (await db.emailSubjectContestEvent.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_EVENT, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, sportEventId: s.sportEventId };
        }) },
        select: { ...FOUND, contestId: true, sportEventId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, sportEventId: row.sportEventId } }));
    case EmailSubjectKind.CONTEST_ENTRIES_LIMIT:
      return (await db.emailSubjectContestEntriesLimit.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_ENTRIES_LIMIT, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, entriesPerContest: s.entriesPerContest };
        }) },
        select: { ...FOUND, contestId: true, entriesPerContest: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, entriesPerContest: row.entriesPerContest } }));
    case EmailSubjectKind.CONTEST_RESETTLE:
      return (await db.emailSubjectContestResettle.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.CONTEST_RESETTLE, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, contestId: s.contestId, backgroundJobId: s.backgroundJobId };
        }) },
        select: { ...FOUND, contestId: true, backgroundJobId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, contestId: row.contestId, backgroundJobId: row.backgroundJobId } }));
    case EmailSubjectKind.ENTRY:
      return (await db.emailSubjectEntry.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.ENTRY, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, entryId: s.entryId };
        }) },
        select: { ...FOUND, entryId: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, entryId: row.entryId } }));
    case EmailSubjectKind.ENTRY_SUBMISSION:
      return (await db.emailSubjectEntrySubmission.findMany({
        where: { OR: keys.map((key) => {
          const s = subjectOf(EmailSubjectKind.ENTRY_SUBMISSION, key.about);
          return { templateKey: key.templateKey, recipientKey: key.recipientKey, entryId: s.entryId, sportEventId: s.sportEventId, submittedAt: s.submittedAt };
        }) },
        select: { ...FOUND, entryId: true, sportEventId: true, submittedAt: true },
      })).map((row) => ({ ...foundOf(row), about: { kind, entryId: row.entryId, sportEventId: row.sportEventId, submittedAt: row.submittedAt } }));
  }
}
